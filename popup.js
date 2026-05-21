/**
 * @fileoverview 弹出设置界面逻辑 - 加载/保存用户设置（含文件名自定义、FSSA 直写 Vault）
 * 支持 i18n 国际化，自动跟随浏览器语言
 * @version 0.0.23
 * @author masclown
 * @license GPL-3.0
 * @copyright 2026 unibox
 *
 * AIchat2doc - AI对话导出为Obsidian笔记
 * Copyright (C) 2026 masclown
 */

/** 默认设置值 */
const DEFAULT_SETTINGS = {
  vaultName: 'Obsidian',
  vaultFolderName: '',
  vaultRelativePath: '',          // Vault 内的相对路径（例如 AI/Gemini）
  fileNameMode: 'combined',       // 'combined' | 'template'
  timestampFormat: '12',          // '14' | '12' | '8' | 'none'
  separator: '-',                 // '-' | '_' | ' ' | ''
  sourceMode: 'default',          // 'default' | 'custom'
  customSource: '',               // 自定义来源文本
  fileNameTemplate: '{YYYY}{MM}{DD}{HH}{mm}-{source}' + chrome.i18n.getMessage('chatLog'),
  showRoundButtons: true          // 是否在对话下方显示导出按钮
};

// ========== IndexedDB 工具函数（用于存取 FileSystemDirectoryHandle）==========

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
 * 存储 FileSystemDirectoryHandle 到 IndexedDB
 * @param {string} key - 存储键名
 * @param {FileSystemDirectoryHandle} handle - 目录句柄
 */
async function storeHandle(key, handle) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('handles', 'readwrite');
    tx.objectStore('handles').put(handle, key);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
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

// ========== i18n 国际化 ==========

/**
 * 应用 i18n 国际化翻译到页面所有带 data-i18n 属性的元素
 */
function applyI18n() {
  document.querySelectorAll('[data-i18n]').forEach(el => {
    const key = el.getAttribute('data-i18n');
    const msg = chrome.i18n.getMessage(key);
    if (msg) el.textContent = msg;
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
    const key = el.getAttribute('data-i18n-placeholder');
    const msg = chrome.i18n.getMessage(key);
    if (msg) el.placeholder = msg;
  });
  const titleMsg = chrome.i18n.getMessage('settingsTitle');
  if (titleMsg) document.title = titleMsg;
}

// ========== 文件名预览 ==========

/**
 * 根据当前表单设置生成文件名预览字符串
 * @returns {string} 预览文件名
 */
function generatePreview() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const vars = {
    YYYY: String(now.getFullYear()),
    MM: pad(now.getMonth() + 1),
    DD: pad(now.getDate()),
    HH: pad(now.getHours()),
    mm: pad(now.getMinutes()),
    ss: pad(now.getSeconds()),
    source: 'Gemini',
    title: chrome.i18n.getMessage('sampleTitle') || '关于AI的探讨'
  };

  const mode = document.getElementById('fileNameMode').value;

  if (mode === 'template') {
    const template = document.getElementById('fileNameTemplate').value || DEFAULT_SETTINGS.fileNameTemplate;
    return template.replace(/\{(\w+)\}/g, (_, key) => vars[key] !== undefined ? vars[key] : `{${key}}`);
  }

  const tsFormat = document.getElementById('timestampFormat').value;
  const sourceMode = document.getElementById('sourceMode').value;

  let timestamp = '';
  switch (tsFormat) {
    case '14': timestamp = `${vars.YYYY}${vars.MM}${vars.DD}${vars.HH}${vars.mm}${vars.ss}`; break;
    case '12': timestamp = `${vars.YYYY}${vars.MM}${vars.DD}${vars.HH}${vars.mm}`; break;
    case '8': timestamp = `${vars.YYYY}${vars.MM}${vars.DD}`; break;
    case 'none': timestamp = ''; break;
  }

  const sep = document.getElementById('separator').value;

  let source = '';
  if (sourceMode === 'custom') {
    source = document.getElementById('customSource').value.trim() || chrome.i18n.getMessage('customNamePlaceholder');
  } else if (sourceMode === 'title') {
    source = vars.title;
  } else {
    source = `${vars.source}${chrome.i18n.getMessage('chatLog')}`;
  }

  if (timestamp && source) return `${timestamp}${sep}${source}`;
  if (timestamp) return timestamp;
  return source || chrome.i18n.getMessage('unnamed');
}

/** 更新预览显示 */
async function updatePreview() {
  const fileName = generatePreview();
  document.getElementById('fileNamePreview').textContent = fileName;

  // 实时显示保存路径预览
  chrome.storage.local.get(['vaultFolderName', 'vaultRelativePath'], (res) => {
    const pathRow = document.getElementById('savePathPreviewRow');
    const pathText = document.getElementById('savePathPreview');
    
    if (res.vaultFolderName) {
      const relPath = document.getElementById('vaultRelativePath').value.trim().replace(/^\/+|\/+$/g, '');
      // 拼接一个更像“绝对路径”的字符串，由授权的根文件夹开始
      const fullPath = '/' + [res.vaultFolderName, relPath, fileName + '.md']
        .filter(p => p)
        .join('/'); 
      
      pathText.textContent = fullPath;
      pathRow.style.display = 'flex';
    } else {
      pathRow.style.display = 'none';
    }
  });
}

/** 根据文件名模式切换显示/隐藏对应的设置区域 */
function toggleFileNameMode() {
  const mode = document.getElementById('fileNameMode').value;
  document.getElementById('combinedSettings').style.display = mode === 'combined' ? 'block' : 'none';
  document.getElementById('templateSettings').style.display = mode === 'template' ? 'block' : 'none';
  updatePreview();
}

/** 根据来源模式切换自定义输入框的显示 */
function toggleSourceMode() {
  const sourceMode = document.getElementById('sourceMode').value;
  document.getElementById('customSourceGroup').style.display = sourceMode === 'custom' ? 'flex' : 'none';
  updatePreview();
}

// ========== 设置加载/保存 ==========

/**
 * 从 chrome.storage.local 加载设置并填充到表单
 */
function loadSettings() {
  chrome.storage.local.get(DEFAULT_SETTINGS, (result) => {
    document.getElementById('vaultName').value = result.vaultName || DEFAULT_SETTINGS.vaultName;
    document.getElementById('vaultRelativePath').value = result.vaultRelativePath || '';
    document.getElementById('fileNameMode').value = result.fileNameMode || DEFAULT_SETTINGS.fileNameMode;
    document.getElementById('timestampFormat').value = result.timestampFormat || DEFAULT_SETTINGS.timestampFormat;
    document.getElementById('separator').value = result.separator !== undefined ? result.separator : DEFAULT_SETTINGS.separator;
    document.getElementById('sourceMode').value = result.sourceMode || DEFAULT_SETTINGS.sourceMode;
    document.getElementById('customSource').value = result.customSource || '';
    document.getElementById('fileNameTemplate').value = result.fileNameTemplate || DEFAULT_SETTINGS.fileNameTemplate;
    document.getElementById('showRoundButtons').checked = result.showRoundButtons !== undefined ? result.showRoundButtons : DEFAULT_SETTINGS.showRoundButtons;

    toggleFileNameMode();
    toggleSourceMode();
    updatePreview();
  });
}

/**
 * 将表单中的设置保存到 chrome.storage.local
 */
function saveSettings() {
  const vaultName = document.getElementById('vaultName').value.trim();

  if (!vaultName) {
    showStatus(chrome.i18n.getMessage('vaultNameRequired'), 'error');
    return;
  }

  const settings = {
    vaultName,
    vaultRelativePath: document.getElementById('vaultRelativePath').value.trim().replace(/^\/+|\/+$/g, ''), // 去除首尾斜杠
    fileNameMode: document.getElementById('fileNameMode').value,
    timestampFormat: document.getElementById('timestampFormat').value,
    separator: document.getElementById('separator').value,
    sourceMode: document.getElementById('sourceMode').value,
    customSource: document.getElementById('customSource').value.trim(),
    fileNameTemplate: document.getElementById('fileNameTemplate').value.trim() || DEFAULT_SETTINGS.fileNameTemplate,
    showRoundButtons: document.getElementById('showRoundButtons').checked
  };

  chrome.storage.local.set(settings, () => {
    if (chrome.runtime.lastError) {
      showStatus(chrome.i18n.getMessage('saveFailed', [chrome.runtime.lastError.message]), 'error');
    } else {
      showStatus(chrome.i18n.getMessage('saveSuccess'), 'success');
      // 通知当前标签页的 content.js 更新 per-round 按钮显示
      notifyContentScript('TOGGLE_ROUND_BUTTONS');
    }
  });
}

/**
 * 向当前活动标签页的 content.js 发送消息
 * @param {string} action - 消息类型
 */
async function notifyContentScript(action) {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab) chrome.tabs.sendMessage(tab.id, { action });
  } catch { /* 忽略错误 */ }
}

/**
 * 显示状态消息，2 秒后自动隐藏
 * @param {string} message - 消息文本
 * @param {string} type - 消息类型（'success' 或 'error'）
 */
function showStatus(message, type) {
  const statusEl = document.getElementById('statusMsg');
  statusEl.textContent = message;
  statusEl.className = `status-msg ${type}`;

  clearTimeout(showStatus._timer);
  showStatus._timer = setTimeout(() => {
    statusEl.className = 'status-msg hidden';
  }, 2000);
}

// ========== Vault 文件夹选择（File System Access API）==========

/**
 * 初始化 Vault 文件夹选择器的 UI 状态
 * 检查 IndexedDB 中是否已有保存的目录句柄
 */
async function initVaultFolderUI() {
  try {
    const handle = await getHandle('vaultDir');
    if (handle) {
      updateFolderStatus(handle.name, true);
    }
  } catch {
    // IndexedDB 不可用或无保存的句柄
  }
}

/**
 * 更新 Vault 文件夹状态显示
 * @param {string} folderName - 文件夹名称
 * @param {boolean} active - 是否已激活
 */
function updateFolderStatus(folderName, active) {
  const statusEl = document.getElementById('vaultFolderStatus');
  const pathGroup = document.getElementById('relativePathGroup');
  if (active) {
    statusEl.textContent = chrome.i18n.getMessage('folderSelected', [folderName]) || `已选择：${folderName}`;
    statusEl.classList.add('active');
    if (pathGroup) pathGroup.style.display = 'block';
  } else {
    statusEl.textContent = chrome.i18n.getMessage('folderNotSelected') || '未选择（长对话将下载为文件）';
    statusEl.classList.remove('active');
    if (pathGroup) pathGroup.style.display = 'none';
  }
}

/**
 * 处理"选择文件夹"按钮点击
 * 调用 File System Access API 让用户选择 Obsidian Vault 文件夹
 */
async function handleSelectFolder() {
  try {
    const dirHandle = await window.showDirectoryPicker({
      mode: 'readwrite',
      startIn: 'documents'
    });
    await storeHandle('vaultDir', dirHandle);
    
    // 同步到 storage，以便 content.js 知道可以走 FSSA 路径
    chrome.storage.local.set({ 
      vaultFolderName: dirHandle.name 
    });
    
    updateFolderStatus(dirHandle.name, true);
    showStatus(chrome.i18n.getMessage('saveSuccess'), 'success');
  } catch (err) {
    if (err.name !== 'AbortError') {
      console.error('选择文件夹失败:', err);
      showStatus('选择文件夹失败', 'error');
    }
  }
}

/**
 * 将 Markdown 内容直接写入 Vault 文件夹
 * @param {string} content - Markdown 内容
 * @param {string} fileName - 文件名（含 .md 扩展名）
 * @returns {boolean} 是否写入成功
 */
/**
 * 将 Markdown 内容直接写入 Vault 文件夹
 * @param {string} content - Markdown 内容
 * @param {string} fileName - 文件名（含 .md 扩展名）
 * @param {boolean} autoTrigger - 是否为自动尝试模式。若是，仅查询权限，而不进行可能报错的交互式请求。
 * @returns {Promise<boolean>} 是否写入成功
 */
async function writeToVault(content, fileName, autoTrigger = false) {
  try {
    const dirHandle = await getHandle('vaultDir');
    if (!dirHandle) {
        console.warn('FSSA: 未能获取目录句柄');
        return false;
    }

    // 检查/请求权限
    let perm;
    if (autoTrigger) {
      perm = await dirHandle.queryPermission({ mode: 'readwrite' });
      if (perm !== 'granted') {
        console.warn('FSSA: 自动模式下权限未授予，需要用户手势激活');
        return false;
      }
    } else {
      perm = await dirHandle.requestPermission({ mode: 'readwrite' });
      if (perm !== 'granted') {
        console.warn('FSSA: 权限被拒绝');
        showStatus(chrome.i18n.getMessage('folderPermissionNeeded'), 'error');
        return false;
      }
    }

    // 获取相对路径设置并进入子文件夹
    const settings = await chrome.storage.local.get(['vaultRelativePath']);
    let targetDirHandle = dirHandle;
    
    if (settings.vaultRelativePath) {
        // 将路径按 / 分割，过滤空字符串
        const parts = settings.vaultRelativePath.split('/').filter(p => p.trim());
        for (const part of parts) {
            // 逐级获取或创建子文件夹
            targetDirHandle = await targetDirHandle.getDirectoryHandle(part, { create: true });
        }
    }

    // 在目标目录下创建并写入文件
    const fileHandle = await targetDirHandle.getFileHandle(fileName, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(content);
    await writable.close();
    return true;
  } catch (err) {
    console.error('写入 Vault 文件夹失败:', err);
    return false;
  }
}

/**
 * 打开 Obsidian 中的特定笔记或 Vault
 * @param {string} vaultName - Vault 名称
 * @param {string} [fileName] - 文件名（不含扩展名），不传则仅打开 Vault
 */
async function openObsidianNote(vaultName, fileName) {
  const settings = await chrome.storage.local.get(['vaultRelativePath']);
  let url;
  if (fileName) {
    const noteName = fileName.replace(/\.md$/i, '');
    // 拼接相对路径
    const relPath = settings.vaultRelativePath ? settings.vaultRelativePath + '/' : '';
    const fullPath = relPath + noteName;
    url = `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(fullPath)}`;
  } else {
    url = `obsidian://open?vault=${encodeURIComponent(vaultName)}`;
  }
  const a = document.createElement('a');
  a.href = url;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => a.remove(), 200);
}

/**
 * 处理长内容保存到 Obsidian
 * 优先使用 FSSA 直写 Vault 文件夹，失败时降级为下载文件 + 打开 Vault
 * @param {string} fileName - 文件名
 * @param {string} vaultName - Vault 名称
 * @param {boolean} autoTrigger - 是否为自动尝试模式。如果是，当权限不足时不会执行降级下载。
 * @returns {Promise<boolean>} 保存是否成功完成（如果为自动尝试且由于权限问题未写入，返回 false）
 */
async function handleLongContentSave(fileName, vaultName, autoTrigger = false) {
  try {
    // 从 session 读取暂存的内容
    const data = await chrome.storage.session.get('pendingExport');
    if (!data.pendingExport) {
      if (!autoTrigger) {
        setActionStatus(false);
        showStatus(chrome.i18n.getMessage('noChatFound'), 'error');
      }
      return false;
    }
    const { content } = data.pendingExport;

    // 尝试 FSSA 直写
    const written = await writeToVault(content, fileName, autoTrigger);
    if (written) {
      // 写入成功：打开 Obsidian 中的笔记
      await openObsidianNote(vaultName, fileName);
      if (!autoTrigger) {
        setActionStatus(false, 'longContentSaved');
      }
      // 清除暂存
      chrome.storage.session.remove('pendingExport');
      return true;
    } else {
      // 如果是自动尝试，并且没有成功写入（主要是权限问题），则不能在此处执行降级（因为还没给用户点击的机会）
      if (autoTrigger) {
        return false;
      }
      
      // 用户手动点击且 FSSA 不可用或失败：降级为下载文件 + 打开 Vault
      chrome.runtime.sendMessage({
        action: 'DOWNLOAD_FILE',
        content: content,
        fileName: fileName
      });
      await openObsidianNote(vaultName);
      setActionStatus(false, 'longContentDownloaded');
      
      // 清除暂存
      chrome.storage.session.remove('pendingExport');
      return true;
    }
  } catch (err) {
    console.error('长内容保存失败:', err);
    if (!autoTrigger) {
      setActionStatus(false);
      showStatus(chrome.i18n.getMessage('saveFailed', [err.message || '']), 'error');
    }
    return false;
  }
}

// ========== 事件绑定 ==========

// 页面加载时先应用 i18n 翻译，再读取设置
document.addEventListener('DOMContentLoaded', () => {
  applyI18n();
  loadSettings();
  initVaultFolderUI();
  checkPendingExport();
});

// 保存按钮
document.getElementById('saveBtn').addEventListener('click', saveSettings);

// 模式切换
document.getElementById('fileNameMode').addEventListener('change', toggleFileNameMode);
document.getElementById('sourceMode').addEventListener('change', toggleSourceMode);

// 实时预览
document.getElementById('timestampFormat').addEventListener('change', updatePreview);
document.getElementById('separator').addEventListener('change', updatePreview);
document.getElementById('customSource').addEventListener('input', updatePreview);
document.getElementById('fileNameTemplate').addEventListener('input', updatePreview);
document.getElementById('vaultRelativePath').addEventListener('input', updatePreview); // 相对路径变更同步预览

// Vault 文件夹选择
document.getElementById('selectFolderBtn').addEventListener('click', handleSelectFolder);

// per-round 按钮开关变更时即时通知 content.js
document.getElementById('showRoundButtons').addEventListener('change', () => {
  // 立即保存此设置项
  chrome.storage.local.set({ showRoundButtons: document.getElementById('showRoundButtons').checked });
  notifyContentScript('TOGGLE_ROUND_BUTTONS');
});

// 全量保存/下载按钮
document.getElementById('saveAllChatBtn').addEventListener('click', () => handleAllChatAction('save'));
document.getElementById('downloadAllChatBtn').addEventListener('click', () => handleAllChatAction('download'));

/**
 * 设置操作按钮的状态
 * @param {boolean} loading - 是否处于加载中
 * @param {string} statusKey - 状态文案的 i18n key
 * @param {string} progress - 进度文案
 */
function setActionStatus(loading, statusKey = '', progress = '') {
  const saveBtn = document.getElementById('saveAllChatBtn');
  const dlBtn = document.getElementById('downloadAllChatBtn');
  const statusEl = document.getElementById('statusMsg');

  if (loading) {
    saveBtn.disabled = true;
    dlBtn.disabled = true;
    statusEl.textContent = chrome.i18n.getMessage(statusKey, [progress]);
    statusEl.className = 'status-msg success';
  } else {
    saveBtn.disabled = false;
    dlBtn.disabled = false;
    if (statusKey) {
      showStatus(chrome.i18n.getMessage(statusKey), 'success');
    } else {
      statusEl.className = 'status-msg hidden';
    }
  }
}

/**
 * 处理全量对话导出操作
 * @param {string} action - 'save' | 'download'
 */
async function handleAllChatAction(action) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;

  setActionStatus(true, 'statusLoading', '0%');

  chrome.tabs.sendMessage(tab.id, { action: 'EXTRACT_ALL_CHAT', type: action }, (response) => {
    if (chrome.runtime.lastError) {
      setActionStatus(false);
      showStatus(chrome.i18n.getMessage('noChatFound'), 'error');
      return;
    }
  });
}

/**
 * 检查是否有未处理的长内容导出（popup 重新打开后恢复）
 * 优先进行自动保存（若已获文件夹授权，直接后台写入并唤起 Obsidian 后自关闭 popup）；
 * 若无权限，则修改全量导出按钮为“完成保存到 Obsidian”以引导用户点击。
 */
async function checkPendingExport() {
  try {
    const data = await chrome.storage.session.get('pendingExport');
    if (data.pendingExport) {
      const { fileName, vaultName } = data.pendingExport;
      
      // 尝试静默自动保存
      const autoSuccess = await handleLongContentSave(fileName, vaultName, true);
      if (autoSuccess) {
        // 静默保存成功，直接自动关闭 popup
        window.close();
        return;
      }
      
      // 自动保存失败（通常是需要授权），改变全量导出按钮的状态，引导用户点击以触发权限和保存
      const saveBtn = document.getElementById('saveAllChatBtn');
      const btnText = saveBtn.querySelector('span');
      if (btnText) btnText.textContent = "完成保存到 Obsidian";
      saveBtn.classList.add('pulse-animation');
      
      // 修改按钮点击行为：如果存在 pendingExport，点击它将执行保存
      saveBtn.onclick = async (e) => {
          e.preventDefault();
          // 手动保存，autoTrigger = false
          await handleLongContentSave(fileName, vaultName, false);
          // 延迟刷新，让用户看到成功状态
          setTimeout(() => { location.reload(); }, 1500);
      };
    }
  } catch (err) {
    console.error('检查未处理导出失败:', err);
  }
}

/** 监听来自 content.js / background.js 的处理进度或结果 */
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'EXTRACT_PROGRESS') {
    setActionStatus(true, 'statusLoading', message.progress);
  } else if (message.action === 'EXTRACT_FINISHED') {
    setActionStatus(false, 'saveSuccess');
  } else if (message.action === 'EXTRACT_FINISHED_LONG') {
    // 长内容已暂存，由 popup 处理 FSSA 写入或降级
    // 先尝试自动保存，如果已经获得授权则可以直接静默完成保存并关闭 popup
    (async () => {
      const autoSuccess = await handleLongContentSave(message.fileName, message.vaultName, true);
      if (autoSuccess) {
        window.close();
      } else {
        // 自动保存失败，退回并引导用户手动点击
        const saveBtn = document.getElementById('saveAllChatBtn');
        const btnText = saveBtn.querySelector('span');
        if (btnText) btnText.textContent = "完成保存到 Obsidian";
        saveBtn.classList.add('pulse-animation');
        saveBtn.onclick = async (e) => {
            e.preventDefault();
            await handleLongContentSave(message.fileName, message.vaultName, false);
            setTimeout(() => { location.reload(); }, 1500);
        };
      }
    })();
  } else if (message.action === 'EXTRACT_ERROR') {
    setActionStatus(false);
    showStatus(chrome.i18n.getMessage(message.errorKey || 'noChatFound'), 'error');
  }
});
