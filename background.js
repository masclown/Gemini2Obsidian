/**
 * @fileoverview 后台脚本 - 处理静默下载、协议跳转与长内容暂存
 * 利用 chrome.downloads API 绕过页面端的用户激活限制
 * 利用 chrome.storage.session 暂存全量对话提取结果
 * @version 0.3.0
 */

// 存储当前处于激活状态的授权小窗口信息，映射关系为 windowId -> sourceTabId
const activeAuthWindows = new Map();

/**
 * 一次性迁移：把遗留的 zk* 设置归一到通用 frontmatter* 键（幂等）。
 * - zkEnabled/zkAuthor/zkNoteType → frontmatterEnabled/Author/Type
 * - 仅当旧 ZK 已启用且设过 zkRelativePath 且新 vaultRelativePath 为空时，将子目录迁移到 vaultRelativePath
 * - 迁移后移除遗留 zk* 键
 */
function migrateLegacySettings() {
  try {
    chrome.storage.local.get(
      ['zkEnabled', 'zkAuthor', 'zkNoteType', 'zkRelativePath', 'vaultRelativePath', 'frontmatterEnabled'],
      (raw) => {
        if (chrome.runtime.lastError || !raw) return;
        const hasLegacy = raw.zkEnabled !== undefined || raw.zkAuthor !== undefined ||
          raw.zkNoteType !== undefined || raw.zkRelativePath !== undefined;
        // 新键已存在或无遗留键：无需迁移
        if (!hasLegacy || raw.frontmatterEnabled !== undefined) {
          if (hasLegacy) {
            chrome.storage.local.remove(['zkEnabled', 'zkAuthor', 'zkNoteType', 'zkRelativePath']);
          }
          return;
        }
        const patch = {};
        if (raw.zkEnabled !== undefined) patch.frontmatterEnabled = raw.zkEnabled;
        if (raw.zkAuthor !== undefined) patch.frontmatterAuthor = raw.zkAuthor;
        if (raw.zkNoteType !== undefined) patch.frontmatterType = raw.zkNoteType;
        // 保住老用户的 ZK卡片 子目录（仅在 ZK 开启且新路径为空时）
        if (raw.zkEnabled === true && raw.zkRelativePath && !raw.vaultRelativePath) {
          patch.vaultRelativePath = raw.zkRelativePath;
        }
        chrome.storage.local.set(patch, () => {
          chrome.storage.local.remove(['zkEnabled', 'zkAuthor', 'zkNoteType', 'zkRelativePath']);
        });
      }
    );
  } catch (e) {
    console.warn('migrateLegacySettings 失败', e);
  }
}

// 安装/更新与服务 worker 启动时各跑一次（幂等）
if (chrome.runtime.onInstalled) chrome.runtime.onInstalled.addListener(migrateLegacySettings);
if (chrome.runtime.onStartup) chrome.runtime.onStartup.addListener(migrateLegacySettings);
migrateLegacySettings();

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
    const request = indexedDB.open('Gourd', 1);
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
 * 组合 obsidian://open 笔记 URL（供直接唤起或回传给页面延迟唤起使用）
 * @param {string} vaultName - Vault 名称
 * @param {string} fileName - 文件名
 * @param {string} [overrideRelativePath] - 可选，覆盖存储中的 vaultRelativePath
 * @returns {Promise<string>} obsidian:// URL
 */
async function composeObsidianNoteUrl(vaultName, fileName, overrideRelativePath) {
  const settings = await chrome.storage.local.get(['vaultRelativePath']);
  const effectivePath = overrideRelativePath !== undefined ? overrideRelativePath : settings.vaultRelativePath;
  const noteName = fileName.replace(/\.md$/i, '');
  const relPath = effectivePath ? effectivePath + '/' : '';
  const fullPath = relPath + noteName;
  // 按段编码路径，保留 '/' 作为目录分隔符不被编码为 %2F
  const encodedPath = fullPath.split('/').map(s => encodeURIComponent(s)).join('/');
  return `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodedPath}`;
}

/**
 * 后台静默唤起 Obsidian 笔记
 * @param {string} vaultName - Vault 名称
 * @param {string} fileName - 文件名
 * @param {number} tabId - 目标标签页 ID
 * @param {string} [overrideRelativePath] - 可选，覆盖存储中的 vaultRelativePath（用于 ZK 模式）
 */
async function openObsidianNoteBackground(vaultName, fileName, tabId, overrideRelativePath) {
  const url = await composeObsidianNoteUrl(vaultName, fileName, overrideRelativePath);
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
  const { content, fileName, vaultName, vaultRelativePath, deferOpen } = message;
  const tabId = sender.tab ? sender.tab.id : null;

  try {
    const written = await writeToVaultBackground(content, fileName, vaultRelativePath);
    if (written && tabId) {
      if (deferOpen) {
        // 延迟唤起：不在后台跳转标签页，回传 URL 由页面在进度走满后唤起
        const obsidianUrl = await composeObsidianNoteUrl(vaultName, fileName, vaultRelativePath);
        sendResponse({ status: 'success', obsidianUrl });
      } else {
        await openObsidianNoteBackground(vaultName, fileName, tabId, vaultRelativePath);
        sendResponse({ status: 'success' });
      }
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
  const { content, fileName, vaultName, vaultRelativePath, deferOpen } = message;
  const tabId = sender.tab ? sender.tab.id : null;

  try {
    // 1. 尝试在后台直接静默直写
    const written = await writeToVaultBackground(content, fileName, vaultRelativePath);
    if (written && tabId) {
      console.log('Background FSSA: 静默直写成功');
      if (deferOpen) {
        // 延迟唤起：回传 URL，由页面在进度走满后再唤起，避免跳转打断进度浮窗
        const obsidianUrl = await composeObsidianNoteUrl(vaultName, fileName, vaultRelativePath);
        sendResponse({ status: 'success', direct: true, obsidianUrl });
      } else {
        await openObsidianNoteBackground(vaultName, fileName, tabId, vaultRelativePath);
        sendResponse({ status: 'success', direct: true });
      }
      return;
    }
  } catch (err) {
    console.warn('Background FSSA: 静默直写尝试中出错，将退回到弹窗流程', err);
  }

  // 2. 静默直写失败，转入暂存流程
  // 暂存待授权内容；由 content.js 自动打开的授权小窗（唯一规范路径）读取并完成保存。
  // 不再广播 EXTRACT_FINISHED_LONG，避免与授权小窗并行触发 popup 按钮改造导致状态错位。
  chrome.storage.session.set({
    pendingExport: { content, fileName, vaultName, vaultRelativePath }
  }, () => {
    sendResponse({ status: 'stored', direct: false });
  });
}
