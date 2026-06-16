/**
 * @fileoverview 后台脚本 - 处理静默下载、协议跳转与长内容暂存
 * 利用 chrome.downloads API 绕过页面端的用户激活限制
 * 利用 chrome.storage.session 暂存全量对话提取结果
 * @version 0.0.24
 */

// 存储当前处于激活状态的授权小窗口信息，映射关系为 windowId -> sourceTabId
const activeAuthWindows = new Map();

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'DOWNLOAD_FILE') {
    handleDownloadFile(message, sendResponse);
  } else if (message.action === 'OPEN_OBSIDIAN') {
    handleOpenObsidian(message, sender, sendResponse);
  } else if (message.action === 'STORE_EXPORT_CONTENT') {
    handleStoreExportContent(message, sender, sendResponse);
  } else if (message.action === 'OPEN_TAB_AUTH') {
    const sourceTabId = sender.tab ? sender.tab.id : '';
    const tabUrl = chrome.runtime.getURL(`popup.html?mode=tab&sourceTabId=${sourceTabId}`);
    
    // 设置居中小窗口的宽度和高度
    const width = 450;
    const height = 340;
    
    // 获取当前浏览器窗口以进行居中位置计算
    chrome.windows.getCurrent((currentWindow) => {
      let left = undefined;
      let top = undefined;
      if (currentWindow) {
        left = Math.round(currentWindow.left + (currentWindow.width - width) / 2);
        top = Math.round(currentWindow.top + (currentWindow.height - height) / 2);
      }
      
      chrome.windows.create({
        url: tabUrl,
        type: 'popup',
        width: width,
        height: height,
        left: left,
        top: top,
        focused: true
      }, (win) => {
        if (win && sourceTabId) {
          activeAuthWindows.set(win.id, sourceTabId);
        }
        sendResponse({ status: 'success' });
      });
    });
  } else if (message.action === 'REMOVE_AUTH_WINDOW_MAP') {
    // 授权成功时调用，将窗口从移除监听的映射表中删除，防止触发 onRemoved 错误回滚
    if (message.windowId) {
      activeAuthWindows.delete(message.windowId);
    }
    sendResponse({ status: 'ok' });
  } else if (message.action === 'FSSA_TRY_WRITE') {
    // 轻量级 FSSA 直写尝试：仅写入文件并打开笔记，不做 session 降级
    handleFssaTryWrite(message, sender, sendResponse);
  }
  return true;
});

/**
 * 监听窗口关闭事件
 * 如果授权窗口被用户意外关闭且未完成保存，向源网页发送错误信息，以便恢复网页端按钮状态
 */
chrome.windows.onRemoved.addListener((windowId) => {
  if (activeAuthWindows.has(windowId)) {
    const sourceTabId = activeAuthWindows.get(windowId);
    activeAuthWindows.delete(windowId);
    if (sourceTabId) {
      chrome.tabs.sendMessage(sourceTabId, { action: 'EXTRACT_ERROR', error: 'window_closed' }).catch(() => {
        // 忽略原 Tab 已经关闭时的报错
      });
    }
  }
});

/**
 * 处理文件下载请求 - 将 Markdown 内容通过 chrome.downloads 下载为文件
 * @param {Object} message - 消息对象，包含 content 和 fileName
 * @param {Function} sendResponse - 响应回调
 */
function handleDownloadFile(message, sendResponse) {
  const { content, fileName } = message;
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const reader = new FileReader();

  reader.onload = () => {
    chrome.downloads.download({
      url: reader.result,
      filename: fileName,
      conflictAction: 'uniquify',
      saveAs: false
    });
  };
  reader.readAsDataURL(blob);
  sendResponse({ status: 'started' });
}

/**
 * 处理 Obsidian 协议跳转 - 通过更新标签页地址唤起 Obsidian
 * @param {Object} message - 消息对象，包含 url
 * @param {Object} sender - 发送者信息
 * @param {Function} sendResponse - 响应回调
 */
function handleOpenObsidian(message, sender, sendResponse) {
  chrome.tabs.update(sender.tab.id, { url: message.url });
  sendResponse({ status: 'ok' });
}

// ========== IndexedDB 工具函数（用于 Service Worker 存取 FileSystemDirectoryHandle）==========

/**
 * 打开或创建 IndexedDB 数据库
 * @returns {Promise<IDBDatabase>} 数据库实例
 */
function openDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('AIchat2doc', 1);
    request.onupgradeneeded = (event) => {
      event.target.result.createObjectStore('handles');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/**
 * 从 IndexedDB 获取 FileSystemDirectoryHandle
 * @param {string} key - 存储键名
 * @returns {Promise<FileSystemDirectoryHandle|null>} 目录句柄或 null
 */
async function getHandle(key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('handles', 'readonly');
    const request = tx.objectStore('handles').get(key);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

// ========== 后台直写 Vault 工具函数 ==========

/**
 * 后台直接尝试将 Markdown 内容写入 Vault 文件夹（仅当已获静默授权时成功）
 * @param {string} content - Markdown 内容
 * @param {string} fileName - 文件名
 * @param {string} [overrideRelativePath] - 可选，覆盖存储中的 vaultRelativePath（用于 ZK 模式）
 * @returns {Promise<boolean>} 是否写入成功
 */
async function writeToVaultBackground(content, fileName, overrideRelativePath) {
  try {
    const dirHandle = await getHandle('vaultDir');
    if (!dirHandle) {
      console.warn('Background FSSA: 未能获取目录句柄');
      return false;
    }

    // 检查权限 - 后台无法使用 requestPermission，因此必须在 queryPermission 返回 granted 时才能直写
    const perm = await dirHandle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') {
      console.warn('Background FSSA: 权限非 granted，状态为:', perm);
      return false;
    }

    // 读取相对路径设置并逐级进入/创建文件夹（支持 ZK 模式路径覆盖）
    const settings = await chrome.storage.local.get(['vaultRelativePath']);
    const effectivePath = overrideRelativePath !== undefined ? overrideRelativePath : settings.vaultRelativePath;
    let targetDirHandle = dirHandle;
    
    if (effectivePath) {
      const parts = effectivePath.split('/').filter(p => p.trim());
      for (const part of parts) {
        targetDirHandle = await targetDirHandle.getDirectoryHandle(part, { create: true });
      }
    }

    // 创建文件并写入
    const fileHandle = await targetDirHandle.getFileHandle(fileName, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(content);
    await writable.close();
    return true;
  } catch (err) {
    console.error('Background FSSA 写入 Vault 失败:', err);
    return false;
  }
}

/**
 * 后台静默唤起 Obsidian 笔记
 * @param {string} vaultName - Vault 名称
 * @param {string} fileName - 文件名
 * @param {number} tabId - 目标标签页 ID
 * @param {string} [overrideRelativePath] - 可选，覆盖存储中的 vaultRelativePath（用于 ZK 模式）
 */
async function openObsidianNoteBackground(vaultName, fileName, tabId, overrideRelativePath) {
  const settings = await chrome.storage.local.get(['vaultRelativePath']);
  const effectivePath = overrideRelativePath !== undefined ? overrideRelativePath : settings.vaultRelativePath;
  const noteName = fileName.replace(/\.md$/i, '');
  const relPath = effectivePath ? effectivePath + '/' : '';
  const fullPath = relPath + noteName;
  // 按段编码路径，保留 '/' 作为目录分隔符不被编码为 %2F
  const encodedPath = fullPath.split('/').map(s => encodeURIComponent(s)).join('/');
  const url = `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodedPath}`;
  
  chrome.tabs.update(tabId, { url });
}

/**
 * 轻量级 FSSA 直写尝试：仅写入文件并打开 Obsidian 笔记，不做 session 降级
 * 适用于短内容场景——content.js 在 FSSA 失败时可降级为 obsidian://new
 * @param {Object} message - 消息对象
 * @param {Object} sender - 发送者信息
 * @param {Function} sendResponse - 响应回调
 */
async function handleFssaTryWrite(message, sender, sendResponse) {
  const { content, fileName, vaultName, vaultRelativePath } = message;
  const tabId = sender.tab ? sender.tab.id : null;

  try {
    const written = await writeToVaultBackground(content, fileName, vaultRelativePath);
    if (written && tabId) {
      await openObsidianNoteBackground(vaultName, fileName, tabId, vaultRelativePath);
      sendResponse({ status: 'success' });
      return;
    }
  } catch (err) {
    console.warn('FSSA_TRY_WRITE: 直写失败', err);
  }
  sendResponse({ status: 'failure' });
}

/**
 * 处理长内容暂存与保存请求
 * 先尝试在 Service Worker 后台利用已授权的 FSSA 句柄静默写入文件。
 * 若成功写入，则直接唤起 Obsidian 笔记，不弹出悬浮窗；
 * 若失败（如无权限），则将内容存入 session 暂存，并调用 openPopup 引导用户在 popup 中点击授权。
 * @param {Object} message - 消息对象
 * @param {Object} sender - 发送者信息
 * @param {Function} sendResponse - 响应回调
 */
async function handleStoreExportContent(message, sender, sendResponse) {
  const { content, fileName, vaultName, vaultRelativePath } = message;
  const tabId = sender.tab ? sender.tab.id : null;

  try {
    // 1. 尝试在后台直接静默直写
    const written = await writeToVaultBackground(content, fileName, vaultRelativePath);
    if (written && tabId) {
      console.log('Background FSSA: 静默直写成功，直接唤起 Obsidian');
      await openObsidianNoteBackground(vaultName, fileName, tabId, vaultRelativePath);
      sendResponse({ status: 'success', direct: true });
      return;
    }
  } catch (err) {
    console.warn('Background FSSA: 静默直写尝试中出错，将退回到弹窗流程', err);
  }

  // 2. 静默直写失败，转入原来的暂存弹窗流程
  chrome.storage.session.set({
    pendingExport: { content, fileName, vaultName }
  }, () => {
    // 尝试自动弹出扩展悬浮窗，进一步简化大长篇的直写流程
    if (chrome.action && typeof chrome.action.openPopup === 'function') {
      chrome.action.openPopup().catch(() => {
        // 忽略某些无用户手势限制下的静默报错
      });
    }
    // 转发给 popup（如已打开），通知长内容已就绪
    chrome.runtime.sendMessage({
      action: 'EXTRACT_FINISHED_LONG',
      fileName,
      vaultName
    }).catch(() => {
      // popup 未打开时会报错，忽略即可
      // 下次 popup 打开时会检测 pendingExport 并继续处理
    });
    sendResponse({ status: 'stored', direct: false });
  });
}
