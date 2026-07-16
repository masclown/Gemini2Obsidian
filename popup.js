/**
 * @fileoverview 弹出设置界面逻辑 - 加载/保存用户设置（含文件名自定义、FSSA 直写 Vault）
 * 支持 i18n 国际化，自动跟随浏览器语言
 * @version 0.3.0
 * @author masclown
 * @license GPL-3.0
 * @copyright 2026 unibox
 *
 * Calabash - AI对话导出为Obsidian笔记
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
  showRoundButtons: true,         // 是否在对话下方显示导出按钮
  aiOrganizeEnabled: true,        // 是否在操作栏显示 AI 整理按钮
  // ===== 按钮显示按平台控制（与 content.js DEFAULT_SETTINGS 保持同步）=====
  buttonVisibility: {
    gemini:    { saveObsidian: true, downloadMd: true, saveAll: true, downloadAll: true, aiOrganize: true },
    deepseek:  { saveObsidian: true, downloadMd: true, saveAll: true, downloadAll: true, aiOrganize: true },
    kimi:      { saveObsidian: true, downloadMd: true, saveAll: true, downloadAll: true, aiOrganize: true },
    doubao:    { saveObsidian: true, downloadMd: true, saveAll: true, downloadAll: true, aiOrganize: true },
    qianwen:   { saveObsidian: true, downloadMd: true, saveAll: true, downloadAll: true, aiOrganize: true },
    minimax:   { saveObsidian: true, downloadMd: true, saveAll: true, downloadAll: true, aiOrganize: true }
  },
  // ===== ZK 笔记元索引设置（与 content.js DEFAULT_SETTINGS 保持同步）=====
  zkEnabled: false,
  zkAuthor: 'Watchin',
  zkRelativePath: 'ZK卡片',
  zkNoteType: 'note'
};

/** 按钮可见性字段定义 */
const BV_FIELDS = ['saveObsidian', 'downloadMd', 'saveAll', 'downloadAll', 'aiOrganize'];
const BV_BTN_IDS = {
  saveObsidian: 'bv_saveObsidian',
  downloadMd: 'bv_downloadMd',
  saveAll: 'bv_saveAll',
  downloadAll: 'bv_downloadAll',
  aiOrganize: 'bv_aiOrganize'
};
let currentBvTab = 'all'; // 当前选中的平台 Tab（'all' 或平台 key）
/** 当前内存中的按钮可见性配置（与 storage 中的 buttonVisibility 同步） */
let stateButtonVisibility = cloneButtonVisibility(DEFAULT_SETTINGS.buttonVisibility);

// ========== IndexedDB 工具函数（用于存取 FileSystemDirectoryHandle）==========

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

  // ZK 模式下使用专用文件名格式预览
  const zkEnabledEl = document.getElementById('zkEnabled');
  if (zkEnabledEl && zkEnabledEl.checked) {
    const zkTs = `${vars.YYYY}${vars.MM}${vars.DD}${vars.HH}${vars.mm}`;
    const zkTitle = vars.title.length > 20 ? vars.title.substring(0, 20) : vars.title;
    return `${zkTs}-${zkTitle}`;
  }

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
      // ZK 模式下使用 zkRelativePath，否则使用常规 vaultRelativePath
      const zkEnabledEl = document.getElementById('zkEnabled');
      let relPath;
      if (zkEnabledEl && zkEnabledEl.checked) {
        relPath = document.getElementById('zkRelativePath').value.trim().replace(/^\/+|\/+$/g, '');
      } else {
        relPath = document.getElementById('vaultRelativePath').value.trim().replace(/^\/+|\/+$/g, '');
      }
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

// ========== 按钮显示控制（按平台） ==========

/**
 * 从 DEFAULT_SETTINGS.buttonVisibility 派生所有平台 key 列表
 * @returns {string[]} 平台 key 数组
 */
function getAllPlatformKeys() {
  return Object.keys(DEFAULT_SETTINGS.buttonVisibility || {});
}

/**
 * 深度拷贝一份按钮可见性配置，避免与原对象共享引用
 * @param {Object} bv - 原始 buttonVisibility 对象
 * @returns {Object} 深拷贝后的对象
 */
function cloneButtonVisibility(bv) {
  const out = {};
  for (const key of Object.keys(bv || {})) {
    out[key] = { ...bv[key] };
  }
  return out;
}

/**
 * 确保 storage 中读出的 buttonVisibility 结构完整，缺失字段以默认值补齐
 * @param {Object} raw - 从 storage 读出的原始 buttonVisibility
 * @returns {Object} 补齐后的完整配置
 */
function normalizeButtonVisibility(raw) {
  const out = cloneButtonVisibility(DEFAULT_SETTINGS.buttonVisibility);
  if (!raw || typeof raw !== 'object') return out;
  for (const platform of Object.keys(out)) {
    const src = raw[platform];
    if (src && typeof src === 'object') {
      for (const field of BV_FIELDS) {
        if (typeof src[field] === 'boolean') out[platform][field] = src[field];
      }
    }
  }
  return out;
}

/**
 * 根据当前 Tab 渲染 5 个按钮开关的状态
 * - "all" Tab：若所有平台配置完全一致则显示该值，否则显示为 checked 但用户修改将触发批量同步
 * - 具体平台 Tab：加载该平台的真实配置
 * @param {string} tab - 'all' 或平台 key
 */
function renderButtonVisibilityForTab(tab) {
  const bv = stateButtonVisibility;
  if (tab === 'all') {
    const platformKeys = getAllPlatformKeys();
    if (platformKeys.length === 0) return;
    const first = bv[platformKeys[0]];
    // 检查所有平台是否完全一致
    let allSame = true;
    for (const field of BV_FIELDS) {
      for (const p of platformKeys) {
        if (!bv[p] || bv[p][field] !== first[field]) { allSame = false; break; }
      }
      if (!allSame) break;
    }
    // 若不完全一致，仍显示当前第一个平台的值（用户修改会触发批量同步逻辑）
    for (const field of BV_FIELDS) {
      const el = document.getElementById(BV_BTN_IDS[field]);
      if (el) el.checked = first[field] !== false;
    }
  } else {
    const cfg = bv[tab] || DEFAULT_SETTINGS.buttonVisibility[tab];
    for (const field of BV_FIELDS) {
      const el = document.getElementById(BV_BTN_IDS[field]);
      if (el) el.checked = cfg[field] !== false;
    }
  }
}

/**
 * 从 UI 收集按钮可见性写回 stateButtonVisibility
 * - "all" Tab：将当前 UI 状态批量应用到所有平台
 * - 具体平台 Tab：只更新该平台
 */
function collectButtonVisibilityFromUI() {
  if (!stateButtonVisibility) return;
  const tab = currentBvTab;
  const uiState = {};
  for (const field of BV_FIELDS) {
    const el = document.getElementById(BV_BTN_IDS[field]);
    uiState[field] = !!(el && el.checked);
  }
  if (tab === 'all') {
    for (const p of getAllPlatformKeys()) {
      if (!stateButtonVisibility[p]) stateButtonVisibility[p] = {};
      Object.assign(stateButtonVisibility[p], uiState);
    }
  } else {
    if (!stateButtonVisibility[tab]) stateButtonVisibility[tab] = { ...DEFAULT_SETTINGS.buttonVisibility[tab] };
    Object.assign(stateButtonVisibility[tab], uiState);
  }
}

/**
 * 将 UI 变更即时持久化到 storage 并通知当前标签页 content.js
 * @param {string} [tabOverride] - 可选，若提供则视为切换到该 Tab 后触发的变更
 */
function persistButtonVisibilityChange(tabOverride) {
  if (tabOverride) currentBvTab = tabOverride;
  collectButtonVisibilityFromUI();
  // 同步到 storage（不影响其他字段）
  chrome.storage.local.set({ buttonVisibility: stateButtonVisibility }, () => {
    notifyContentScript('TOGGLE_ROUND_BUTTONS');
  });
}

/**
 * 从当前 UI 收集按钮可见性并返回完整的 buttonVisibility 对象（用于保存）
 * 与 collectButtonVisibilityFromUI 的区别：本函数会返回补齐了所有平台所有字段的完整对象
 * @returns {Object} 完整的 buttonVisibility
 */
function collectButtonVisibilityForSave() {
  // 先把当前 UI 状态写回 stateButtonVisibility
  collectButtonVisibilityFromUI();
  // 以 DEFAULT_SETTINGS.buttonVisibility 为模板，补齐缺失字段
  const out = cloneButtonVisibility(DEFAULT_SETTINGS.buttonVisibility);
  for (const p of getAllPlatformKeys()) {
    if (stateButtonVisibility[p]) {
      for (const field of BV_FIELDS) {
        if (typeof stateButtonVisibility[p][field] === 'boolean') {
          out[p][field] = stateButtonVisibility[p][field];
        }
      }
    }
  }
  return out;
}

/**
 * 为平台 Tab 按钮绑定点击切换逻辑
 */
function bindPlatformTabs() {
  const tabsContainer = document.getElementById('platformTabs');
  if (!tabsContainer) return;
  tabsContainer.querySelectorAll('.platform-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-platform') || 'all';
      if (target === currentBvTab) return;
      // 先把当前 Tab 的 UI 状态写回内存（避免切换丢失未保存的修改）
      collectButtonVisibilityFromUI();
      currentBvTab = target;
      // 更新 active 样式
      tabsContainer.querySelectorAll('.platform-tab').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      // 用新 Tab 的配置重新渲染面板
      renderButtonVisibilityForTab(currentBvTab);
    });
  });
}

/**
 * 为 5 个按钮可见性 checkbox 绑定 change 事件（变更即写回 storage 并通知 content.js）
 */
function bindButtonVisibilityEvents() {
  for (const field of BV_FIELDS) {
    const el = document.getElementById(BV_BTN_IDS[field]);
    if (!el) continue;
    el.addEventListener('change', () => {
      persistButtonVisibilityChange();
    });
  }
}

// ========== ZK 笔记元索引设置 ==========

/**
 * 根据 ZK 总开关状态显示/隐藏 ZK 详细设置区
 */
function toggleZKSettings() {
  const enabled = document.getElementById('zkEnabled').checked;
  const detail = document.getElementById('zkDetailSettings');
  if (detail) detail.style.display = enabled ? 'block' : 'none';
  updateZKFrontmatterPreview();
  updatePreview();
}

/**
 * 更新 Frontmatter 预览区显示
 */
function updateZKFrontmatterPreview() {
  const previewEl = document.getElementById('zkFrontmatterPreview');
  if (!previewEl) return;
  const enabled = document.getElementById('zkEnabled').checked;
  if (!enabled) {
    previewEl.textContent = '(ZK 模式未启用)';
    return;
  }
  const author = document.getElementById('zkAuthor').value.trim() || 'Watchin';
  const noteType = document.getElementById('zkNoteType').value.trim() || 'note';
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const dateStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  previewEl.textContent = `---\nauthor: ${author}\ncreated_at: ${dateStr}\nupdated_at: ${dateStr}\ntype: ${noteType}\ntags:\n  - 工具/Gemini\n---`;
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
    document.getElementById('aiOrganizeEnabled').checked = result.aiOrganizeEnabled !== undefined ? result.aiOrganizeEnabled : DEFAULT_SETTINGS.aiOrganizeEnabled;

    // 加载按钮可见性按平台配置（补齐缺失字段）
    stateButtonVisibility = normalizeButtonVisibility(result.buttonVisibility);
    // 若 storage 中原本没有 buttonVisibility 或不完整，立即回写一次以保证下次读取为完整结构
    const bvRaw = result.buttonVisibility;
    const isIncomplete = !bvRaw || typeof bvRaw !== 'object' ||
      getAllPlatformKeys().some(p => {
        const src = bvRaw[p];
        if (!src || typeof src !== 'object') return true;
        return BV_FIELDS.some(f => typeof src[f] !== 'boolean');
      });
    if (isIncomplete) {
      chrome.storage.local.set({ buttonVisibility: stateButtonVisibility });
    }
    renderButtonVisibilityForTab(currentBvTab);

    // ZK 设置加载
    document.getElementById('zkEnabled').checked = result.zkEnabled !== undefined ? result.zkEnabled : DEFAULT_SETTINGS.zkEnabled;
    document.getElementById('zkAuthor').value = result.zkAuthor || DEFAULT_SETTINGS.zkAuthor;
    document.getElementById('zkRelativePath').value = result.zkRelativePath || DEFAULT_SETTINGS.zkRelativePath;
    document.getElementById('zkNoteType').value = result.zkNoteType || DEFAULT_SETTINGS.zkNoteType;
    toggleZKSettings();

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
    showRoundButtons: document.getElementById('showRoundButtons').checked,
    aiOrganizeEnabled: document.getElementById('aiOrganizeEnabled').checked,
    // 按钮可见性按平台配置：从当前 UI 收集并写回完整结构
    buttonVisibility: collectButtonVisibilityForSave(),
    // ZK 设置保存
    zkEnabled: document.getElementById('zkEnabled').checked,
    zkAuthor: document.getElementById('zkAuthor').value.trim() || DEFAULT_SETTINGS.zkAuthor,
    zkRelativePath: document.getElementById('zkRelativePath').value.trim() || DEFAULT_SETTINGS.zkRelativePath,
    zkNoteType: document.getElementById('zkNoteType').value.trim() || DEFAULT_SETTINGS.zkNoteType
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
      showStatus(chrome.i18n.getMessage('selectFolderFailed') || '选择文件夹失败', 'error');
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
async function writeToVault(content, fileName, autoTrigger = false, overrideRelativePath) {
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

    // 获取相对路径设置并进入子文件夹（优先使用调用方透传的路径，确保与 content.js 计算的 ZK 路径一致）
    const settings = await chrome.storage.local.get(['vaultRelativePath']);
    const effectivePath = overrideRelativePath !== undefined ? overrideRelativePath : settings.vaultRelativePath;
    let targetDirHandle = dirHandle;
    
    if (effectivePath) {
        // 将路径按 / 分割，过滤空字符串
        const parts = effectivePath.split('/').filter(p => p.trim());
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
async function openObsidianNote(vaultName, fileName, overrideRelativePath) {
  const settings = await chrome.storage.local.get(['vaultRelativePath']);
  const effectivePath = overrideRelativePath !== undefined ? overrideRelativePath : settings.vaultRelativePath;
  let url;
  if (fileName) {
    const noteName = fileName.replace(/\.md$/i, '');
    // 拼接相对路径
    const relPath = effectivePath ? effectivePath + '/' : '';
    const fullPath = relPath + noteName;
    // 按段编码路径，保留 '/' 作为目录分隔符不被编码为 %2F
    const encodedPath = fullPath.split('/').map(s => encodeURIComponent(s)).join('/');
    url = `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodedPath}`;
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
    const { content, vaultRelativePath } = data.pendingExport;

    // 尝试 FSSA 直写（透传 content.js 计算并暂存的相对路径，确保 ZK 模式路径一致）
    const written = await writeToVault(content, fileName, autoTrigger, vaultRelativePath);
    if (written) {
      // 写入成功：打开 Obsidian 中的笔记
      await openObsidianNote(vaultName, fileName, vaultRelativePath);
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
  bindPlatformTabs();
  bindButtonVisibilityEvents();
  initVaultFolderUI();
  checkPendingExport();
  initTabAuthFlow();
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

// ZK 笔记元索引设置
document.getElementById('zkEnabled').addEventListener('change', toggleZKSettings);
document.getElementById('zkAuthor').addEventListener('input', updateZKFrontmatterPreview);
document.getElementById('zkRelativePath').addEventListener('input', updatePreview);
document.getElementById('zkNoteType').addEventListener('input', updateZKFrontmatterPreview);

// Vault 文件夹选择
document.getElementById('selectFolderBtn').addEventListener('click', handleSelectFolder);

// per-round 按钮开关变更时即时通知 content.js
document.getElementById('showRoundButtons').addEventListener('change', () => {
  // 立即保存此设置项
  chrome.storage.local.set({ showRoundButtons: document.getElementById('showRoundButtons').checked });
  notifyContentScript('TOGGLE_ROUND_BUTTONS');
});

// AI 整理按钮开关变更时即时保存并通知 content.js 重新应用显隐
document.getElementById('aiOrganizeEnabled').addEventListener('change', () => {
  chrome.storage.local.set({ aiOrganizeEnabled: document.getElementById('aiOrganizeEnabled').checked });
  notifyContentScript('TOGGLE_ROUND_BUTTONS');
});

// 全量保存/下载按钮
let isActionInProgress = false;
let actionSafetyTimer = null;
document.getElementById('saveAllChatBtn').addEventListener('click', () => handleAllChatAction('save'));
document.getElementById('downloadAllChatBtn').addEventListener('click', () => handleAllChatAction('download'));

/**
 * 设置操作按钮及同步进度条的状态
 * @param {boolean} loading - 是否处于加载中
 * @param {string} statusKey - 状态文案的 i18n key
 * @param {string} progress - 进度文案（如 "35%"）
 */
function setActionStatus(loading, statusKey = '', progress = '') {
  const saveBtn = document.getElementById('saveAllChatBtn');
  const dlBtn = document.getElementById('downloadAllChatBtn');
  const statusEl = document.getElementById('statusMsg');
  const progressContainer = document.getElementById('progressContainer');
  const progressBar = document.getElementById('progressBar');
  const progressStatus = document.getElementById('progressStatus');
  const progressPercent = document.getElementById('progressPercent');

  if (loading) {
    saveBtn.disabled = true;
    dlBtn.disabled = true;
    
    // 显示进度条容器，隐藏普通状态提示框
    if (progressContainer) {
      progressContainer.classList.remove('hidden');
    }
    statusEl.className = 'status-msg hidden';

    // 更新进度状态文本及百分比
    if (progressStatus) {
      progressStatus.textContent = chrome.i18n.getMessage(statusKey, [progress]) || `正在提取对话中... ${progress}`;
    }
    if (progressPercent) {
      progressPercent.textContent = progress;
    }
    if (progressBar) {
      // 提取百分比数字，设置进度条宽度
      const percentNum = parseInt(progress, 10) || 0;
      progressBar.style.width = `${percentNum}%`;
    }
  } else {
    saveBtn.disabled = false;
    dlBtn.disabled = false;
    
    // 隐藏进度条容器
    if (progressContainer) {
      progressContainer.classList.add('hidden');
    }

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
  if (isActionInProgress) return;
  isActionInProgress = true;

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) { isActionInProgress = false; return; }

  setActionStatus(true, 'statusLoading', '0%');

  // 安全超时：5 分钟后若仍未收到完成消息，自动重置操作锁防止永久卡死
  actionSafetyTimer = setTimeout(() => {
    if (isActionInProgress) {
      isActionInProgress = false;
      setActionStatus(false);
      showStatus(chrome.i18n.getMessage('saveFailed') || '操作超时，请重试', 'error');
    }
  }, 5 * 60 * 1000);

  chrome.tabs.sendMessage(tab.id, { action: 'EXTRACT_ALL_CHAT', type: action }, (response) => {
    // 无论成功与否，消息已送达（或失败），清除安全超时定时器
    clearTimeout(actionSafetyTimer);
    actionSafetyTimer = null;

    if (chrome.runtime.lastError) {
      isActionInProgress = false;
      setActionStatus(false);
      showStatus(chrome.i18n.getMessage('noChatFound'), 'error');
      return;
    }
    // 成功送达：保持 isActionInProgress = true，等 EXTRACT_FINISHED / EXTRACT_ERROR 消息释放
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
        // 静默保存成功，通知 content.js 隐藏浮窗，然后自动关闭 popup
        notifyContentFinished();
        window.close();
        return;
      }
      
      // 自动保存失败（通常是需要授权），改变全量导出按钮的状态，引导用户点击以触发权限和保存
      const saveBtn = document.getElementById('saveAllChatBtn');
      const btnText = saveBtn.querySelector('span');
      if (btnText) btnText.textContent = chrome.i18n.getMessage('finishSaveToObsidian') || "完成保存到 Obsidian";
      saveBtn.classList.add('pulse-animation');

      // 同时禁用下载按钮，防止用户通过下载按钮触发新的流程导致重复
      const dlBtn = document.getElementById('downloadAllChatBtn');
      dlBtn.disabled = true;
      dlBtn.style.opacity = '0.5';
      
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

/**
 * 初始化新标签页授权引导流程
 * 当 popup.html 被以 ?mode=tab 方式打开时激活，简化长对话保存的多步授权动作
 */
async function initTabAuthFlow() {
  const urlParams = new URLSearchParams(window.location.search);
  const isTabAuth = urlParams.get('mode') === 'tab';
  if (!isTabAuth) return;

  const sourceTabIdStr = urlParams.get('sourceTabId');
  const sourceTabId = sourceTabIdStr ? parseInt(sourceTabIdStr, 10) : null;

  document.body.classList.add('tab-auth-mode');
  const tabAuthCard = document.getElementById('tabAuthCard');
  if (tabAuthCard) {
    tabAuthCard.classList.remove('hidden');
  }

  const tabAuthTitle = document.getElementById('tabAuthTitle');
  const tabAuthDesc = document.getElementById('tabAuthDesc');
  const authBtn = document.getElementById('tabAuthBtn');

  // 获取当前的文件夹设置并配置文案与提示
  chrome.storage.local.get(['vaultFolderName'], (res) => {
    const hasFolder = !!res.vaultFolderName;
    // 用独立元素追加提示，避免 innerHTML 拼接动态文件夹名（防御性）
    const buildTip = () => {
      const tip = document.createElement('span');
      tip.style.cssText = 'font-size: 11px; opacity: 0.8; color: #a78bfa; display: block; margin-top: 8px;';
      tip.textContent = chrome.i18n.getMessage('tabAuthClickTip') || '💡 提示：点击窗口任意区域即可快速授权';
      return tip;
    };
    if (hasFolder) {
      if (tabAuthTitle) tabAuthTitle.textContent = chrome.i18n.getMessage('tabAuthTitleActivate') || "激活文件夹权限";
      if (tabAuthDesc) {
        tabAuthDesc.textContent = chrome.i18n.getMessage('tabAuthDescActivate', [res.vaultFolderName]) || `对话过长，保存到 Obsidian 需要激活对文件夹 [${res.vaultFolderName}] 的写入授权。`;
        tabAuthDesc.appendChild(buildTip());
      }
      if (authBtn) authBtn.textContent = chrome.i18n.getMessage('tabAuthBtnActivate', [res.vaultFolderName]) || `激活并保存到 ${res.vaultFolderName}`;
    } else {
      if (tabAuthTitle) tabAuthTitle.textContent = chrome.i18n.getMessage('tabAuthTitleAuthorize') || "授权 Obsidian 文件夹";
      if (tabAuthDesc) {
        tabAuthDesc.textContent = chrome.i18n.getMessage('tabAuthDescAuthorize') || "对话内容过长超出链接限制，建议授权您的 Obsidian 库目录，以便一键直写保存。";
        tabAuthDesc.appendChild(buildTip());
      }
      if (authBtn) authBtn.textContent = chrome.i18n.getMessage('tabAuthBtnAuthorize') || "选择并授权文件夹";
    }
  });

  // 核心授权与保存流程控制函数
  async function triggerAuthFlow() {
    if (!authBtn || authBtn.disabled) return;
    authBtn.disabled = true;
    authBtn.textContent = chrome.i18n.getMessage('tabAuthorizing') || "正在授权...";

    const res = await chrome.storage.local.get(['vaultFolderName']);
    const hasFolder = !!res.vaultFolderName;
    const originalBtnText = hasFolder
      ? (chrome.i18n.getMessage('tabAuthBtnActivate', [res.vaultFolderName]) || `激活并保存到 ${res.vaultFolderName}`)
      : (chrome.i18n.getMessage('tabAuthBtnAuthorize') || "选择并授权文件夹");

    try {
      let dirHandle;
      if (hasFolder) {
        // 已经有文件夹，但权限不够，尝试读取并请求权限
        dirHandle = await getHandle('vaultDir');
        if (dirHandle) {
          const perm = await dirHandle.requestPermission({ mode: 'readwrite' });
          if (perm !== 'granted') {
            showStatus(chrome.i18n.getMessage('tabAuthPermissionDenied') || '权限被拒绝，无法保存', 'error');
            authBtn.disabled = false;
            authBtn.textContent = originalBtnText;
            if (sourceTabId) {
              chrome.tabs.sendMessage(sourceTabId, { action: 'EXTRACT_ERROR', error: 'permission_denied' }).catch(() => {});
            }
            return;
          }
        } else {
          // 重新选择
          dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
          await storeHandle('vaultDir', dirHandle);
          await chrome.storage.local.set({ vaultFolderName: dirHandle.name });
        }
      } else {
        // 首次选择
        dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
        await storeHandle('vaultDir', dirHandle);
        await chrome.storage.local.set({ vaultFolderName: dirHandle.name });
      }
      
      // 执行长对话保存
      const sessionData = await chrome.storage.session.get('pendingExport');
      if (sessionData.pendingExport) {
        const { content, fileName, vaultName, vaultRelativePath } = sessionData.pendingExport;
        const written = await writeToVault(content, fileName, false, vaultRelativePath);
        if (written) {
          // 写入成功：打开 Obsidian 中的笔记
          await openObsidianNote(vaultName, fileName, vaultRelativePath);
          // 清除暂存
          await chrome.storage.session.remove('pendingExport');
          
          // 通知 background 移除此窗口映射，防止触发 onRemoved 报错
          chrome.windows.getCurrent((currentWin) => {
            if (currentWin) {
              chrome.runtime.sendMessage({ action: 'REMOVE_AUTH_WINDOW_MAP', windowId: currentWin.id });
            }
          });
          
          // 发送成功通知给 content.js
          if (sourceTabId) {
            chrome.tabs.sendMessage(sourceTabId, { action: 'EXTRACT_FINISHED' }).catch(() => {});
          }
          
          // 视觉成功反馈，并延时自动关闭
          authBtn.textContent = chrome.i18n.getMessage('tabAuthSaveSuccess') || "保存成功！正在返回...";
          authBtn.style.background = "#10b981"; // 绿色背景
          authBtn.style.boxShadow = "0 4px 15px rgba(16, 185, 129, 0.4)";
          setTimeout(() => {
            window.close();
          }, 1200);
        } else {
          showStatus(chrome.i18n.getMessage('tabAuthWriteFailed') || '写入文件夹失败，请重试', 'error');
          authBtn.disabled = false;
          authBtn.textContent = originalBtnText;
          if (sourceTabId) {
            chrome.tabs.sendMessage(sourceTabId, { action: 'EXTRACT_ERROR', error: 'write_failed' }).catch(() => {});
          }
        }
      } else {
                showStatus(chrome.i18n.getMessage('tabAuthNoContent') || '未找到待导出的对话内容', 'error');
        authBtn.disabled = false;
        authBtn.textContent = originalBtnText;
        if (sourceTabId) {
          chrome.tabs.sendMessage(sourceTabId, { action: 'EXTRACT_ERROR', error: 'no_content' }).catch(() => {});
        }
      }
    } catch (err) {
      // 【Bug #4 修复】AbortError 时不关闭窗口，仅显示提示并恢复按钮状态
      authBtn.disabled = false;
      authBtn.textContent = originalBtnText;
      if (sourceTabId && err.name !== 'AbortError') {
        chrome.tabs.sendMessage(sourceTabId, { action: 'EXTRACT_ERROR', error: err.message }).catch(() => {});
      }
      if (err.name !== 'AbortError') {
        console.error('标签页授权保存失败:', err);
        showStatus(chrome.i18n.getMessage('tabAuthFailed', [err.message || '']) || ('授权或保存失败: ' + err.message), 'error');
      } else {
        // 用户取消了文件夹选择，不关闭窗口，仅显示提示
        showStatus(chrome.i18n.getMessage('tabAuthCancelled') || '授权已取消，请重新点击按钮选择文件夹', 'error');
      }
    }
  }

  // 1. 绑定大按钮的点击事件，并阻止冒泡
  if (authBtn) {
    authBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      triggerAuthFlow();
    });
  }

  // 2. 降级下载按钮事件
  const fallbackLink = document.getElementById('tabAuthDownloadFallback');
  if (fallbackLink) {
    fallbackLink.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      try {
        const sessionData = await chrome.storage.session.get('pendingExport');
        if (sessionData.pendingExport) {
          const { content, fileName } = sessionData.pendingExport;
          chrome.runtime.sendMessage({
            action: 'DOWNLOAD_FILE',
            content: content,
            fileName: fileName
          });
          // 清除暂存
          await chrome.storage.session.remove('pendingExport');
          
          // 通知 background 移除此窗口映射，防止触发 onRemoved 报错
          chrome.windows.getCurrent((currentWin) => {
            if (currentWin) {
              chrome.runtime.sendMessage({ action: 'REMOVE_AUTH_WINDOW_MAP', windowId: currentWin.id });
            }
          });
          
          // 告知网页端成功，网页端进度条展示"已开始下载"并淡出
          if (sourceTabId) {
            chrome.tabs.sendMessage(sourceTabId, { action: 'EXTRACT_FINISHED' }).catch(() => {});
          }
          
          fallbackLink.textContent = chrome.i18n.getMessage('tabAuthDownloadStarted') || "已开始下载...";
          fallbackLink.style.color = "#10b981";
          
          setTimeout(() => {
            window.close();
          }, 1200);
        } else {
                  showStatus(chrome.i18n.getMessage('tabAuthNoContent') || '未找到待导出的对话内容', 'error');
        }
      } catch (err) {
        console.error('降级下载失败:', err);
      }
    });
  }
}

/**
 * 向当前活动标签页的 content.js 发送 EXTRACT_FINISHED 消息，以触发浮窗隐藏
 */
async function notifyContentFinished() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab) chrome.tabs.sendMessage(tab.id, { action: 'EXTRACT_FINISHED' }).catch(() => {});
  } catch { /* 忽略错误 */ }
}

/** 监听来自 content.js / background.js 的处理进度或结果 */
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'EXTRACT_PROGRESS') {
    setActionStatus(true, 'statusLoading', message.progress);
  } else if (message.action === 'EXTRACT_FINISHED') {
    clearTimeout(actionSafetyTimer);
    actionSafetyTimer = null;
    isActionInProgress = false;
    setActionStatus(false, 'saveSuccess');
  } else if (message.action === 'EXTRACT_ABORTED') {
    clearTimeout(actionSafetyTimer);
    actionSafetyTimer = null;
    isActionInProgress = false;
    setActionStatus(false, 'statusCancelled');
  } else if (message.action === 'EXTRACT_FINISHED_LONG') {
    // 长内容已暂存，由 popup 处理 FSSA 写入或降级
    // 先尝试自动保存，如果已经获得授权则可以直接静默完成保存并关闭 popup
    (async () => {
      const autoSuccess = await handleLongContentSave(message.fileName, message.vaultName, true);
      if (autoSuccess) {
        // 通知 content.js 保存已完成，可以隐藏浮窗
        clearTimeout(actionSafetyTimer);
        actionSafetyTimer = null;
        isActionInProgress = false;
        notifyContentFinished();
        window.close();
      } else {
        // 自动保存失败，退回并引导用户手动点击
        clearTimeout(actionSafetyTimer);
        actionSafetyTimer = null;
        isActionInProgress = false;
        const saveBtn = document.getElementById('saveAllChatBtn');
        const btnText = saveBtn.querySelector('span');
        if (btnText) btnText.textContent = chrome.i18n.getMessage('finishSaveToObsidian') || "完成保存到 Obsidian";
        saveBtn.classList.add('pulse-animation');

        // 同时禁用下载按钮，防止用户通过下载按钮触发新的流程导致重复
        const dlBtn = document.getElementById('downloadAllChatBtn');
        dlBtn.disabled = true;
        dlBtn.style.opacity = '0.5';

        saveBtn.onclick = async (e) => {
            e.preventDefault();
            await handleLongContentSave(message.fileName, message.vaultName, false);
            setTimeout(() => { location.reload(); }, 1500);
        };
      }
    })();
  } else if (message.action === 'EXTRACT_ERROR') {
    clearTimeout(actionSafetyTimer);
    actionSafetyTimer = null;
    isActionInProgress = false;
    setActionStatus(false);
    const errKey = message.errorKey || 'noChatFound';
    const errText = errKey === 'saveFailed'
      ? chrome.i18n.getMessage('saveFailed', [message.errorMsg || ''])
      : chrome.i18n.getMessage(errKey);
    showStatus(errText, 'error');
  }
});
