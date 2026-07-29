/**
 * @fileoverview 主模块 - 适配多平台
 * @version 0.3.0
 * @author masclown
 * @license GPL-3.0
 * @copyright 2026 unibox
 * 
 * Calabash - AI对话导出为Obsidian笔记
 */

/**
 * Obsidian URI 编码后最大字符数阈值
 * 超过此长度时将使用 FSSA 直写 Vault 或下载文件作为降级方案
 * macOS/Linux 支持更长的协议 URL，Windows 受 ShellExecute 限制较低
 * 由于超过 20000 字符的 URL 协议唤起在 Chrome 中常被忽略，此处调低至保守值以确保反馈
 */
const OBSIDIAN_URL_MAX_ENCODED = 15000;

/** 全量对话提取是否已被用户取消 */
let isExtractingCancelled = false;
/** 全量对话提取页面进度浮窗 DOM 引用 */
let progressOverlayEl = null;
/** 全量对话提取是否正在进行中（防重入锁） */
let isExtracting = false;
/** 延迟唤起 Obsidian 的定时器句柄（用户取消时可清除，避免已取消仍唤起） */
let pendingOpenTimer = null;

/**
 * 创建并显示全量对话提取的网页端进度提示浮窗
 * @param {string} type - 导出操作类型（'save' 或 'download'）
 */
function showExtractionProgress(type) {
    if (progressOverlayEl) {
        progressOverlayEl.remove();
    }
    isExtractingCancelled = false;

    progressOverlayEl = document.createElement('div');
    progressOverlayEl.className = 'gourd-progress-overlay';

    const card = document.createElement('div');
    card.className = 'gourd-progress-card';

    const header = document.createElement('div');
    header.className = 'gourd-progress-header';

    const percent = document.createElement('div');
    percent.className = 'gourd-progress-percent';
    percent.id = 'gourd-percent-num';
    percent.textContent = '0%';

    const text = document.createElement('div');
    text.className = 'gourd-progress-text';
    text.id = 'gourd-progress-status-text';
    const initMsg = chrome.i18n.getMessage('statusLoading', ['0%']) || '正在加载历史对话 0%...';
    text.textContent = initMsg;

    header.appendChild(percent);
    header.appendChild(text);

    const track = document.createElement('div');
    track.className = 'gourd-progress-bar-track';

    const bar = document.createElement('div');
    bar.className = 'gourd-progress-bar';
    bar.id = 'gourd-progress-bar-fill';
    bar.style.width = '0%';

    track.appendChild(bar);

    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'gourd-progress-cancel-btn';
    cancelBtn.textContent = chrome.i18n.getMessage('cancel') || '取消';
    cancelBtn.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        isExtractingCancelled = true;
        isExtracting = false;
        hideExtractionProgress();
    };

    const hint = document.createElement('div');
    hint.className = 'gourd-progress-hint';
    hint.id = 'gourd-progress-hint';
    hint.style.cssText = 'display: none !important; margin-top: 10px !important; font-size: 12px !important; line-height: 1.5 !important; opacity: 0.72 !important; max-width: 300px !important; text-align: center !important;';

    card.appendChild(header);
    card.appendChild(track);
    card.appendChild(cancelBtn);
    card.appendChild(hint);
    progressOverlayEl.appendChild(card);

    document.body.appendChild(progressOverlayEl);
}

/**
 * 更新网页端进度浮窗中的进度条宽度与状态文字
 * @param {number} progress - 进度百分比数值 (0 - 100 整数)
 * @param {string} [statusText] - 自定义的状态文本。若不传则依据 progress 自动计算
 */
function updateExtractionProgress(progress, statusText) {
    if (!progressOverlayEl) return;

    const percentEl = document.getElementById('gourd-percent-num');
    const barEl = document.getElementById('gourd-progress-bar-fill');
    const textEl = document.getElementById('gourd-progress-status-text');

    const roundedProgress = Math.min(100, Math.max(0, Math.round(progress)));

    if (percentEl) {
        percentEl.textContent = `${roundedProgress}%`;
    }
    if (barEl) {
        barEl.style.width = `${roundedProgress}%`;
    }
    if (textEl) {
        if (statusText) {
            textEl.textContent = statusText;
        } else {
            textEl.textContent = chrome.i18n.getMessage('statusLoading', [`${roundedProgress}%`]) || `正在加载历史对话 ${roundedProgress}%...`;
        }
    }
}

/**
 * 淡出并销毁网页端进度提取浮窗 DOM
 */
function hideExtractionProgress() {
    // 清除待触发的延迟唤起，避免取消/关闭后仍打开 Obsidian
    if (pendingOpenTimer) { clearTimeout(pendingOpenTimer); pendingOpenTimer = null; }
    if (!progressOverlayEl) return;
    progressOverlayEl.classList.add('fade-out');
    const overlay = progressOverlayEl;
    progressOverlayEl = null;
    setTimeout(() => {
        overlay.remove();
    }, 300);
}

/**
 * 在进度浮窗底部显示一行浅色引导提示（不打断当前流程）
 * @param {string} text - 提示文本
 */
function showProgressHint(text) {
    const hintEl = document.getElementById('gourd-progress-hint');
    if (hintEl) {
        hintEl.textContent = text;
        hintEl.style.setProperty('display', 'block', 'important');
    }
}

/** 默认设置值 */
const DEFAULT_SETTINGS = {
    vaultName: 'Obsidian',
    vaultFolderName: '',      // FSSA 授权的文件夹名称（由 popup 设置）
    vaultRelativePath: '',    // Vault 内的相对路径（例如 AI/Gemini）
    fileNameMode: 'combined',
    timestampFormat: '12',
    separator: '-',
    sourceMode: 'default',
    customSource: '',
    fileNameTemplate: '{YYYY}{MM}{DD}{HH}{mm}-{source}' + chrome.i18n.getMessage('chatLog'),
    showRoundButtons: true,  // 是否在操作栏显示全量导出按钮
    aiOrganizeEnabled: true, // 是否在操作栏显示 AI 整理按钮
    // ===== 按钮显示按平台控制（与 popup.js DEFAULT_SETTINGS 保持同步）=====
    buttonVisibility: {
        gemini:    { saveObsidian: true, downloadMd: true, saveAll: true, downloadAll: true, aiOrganize: true },
        deepseek:  { saveObsidian: true, downloadMd: true, saveAll: true, downloadAll: true, aiOrganize: true },
        kimi:      { saveObsidian: true, downloadMd: true, saveAll: true, downloadAll: true, aiOrganize: true },
        doubao:    { saveObsidian: true, downloadMd: true, saveAll: true, downloadAll: true, aiOrganize: true },
        qianwen:   { saveObsidian: true, downloadMd: true, saveAll: true, downloadAll: true, aiOrganize: true },
        minimax:   { saveObsidian: true, downloadMd: true, saveAll: true, downloadAll: true, aiOrganize: true }
    },
    // ===== 笔记 Frontmatter（元数据）设置（与 popup.js DEFAULT_SETTINGS 保持同步）=====
    // Frontmatter 为所有笔记通用的可选元数据；保存子目录由 vaultRelativePath 决定
    frontmatterEnabled: false,
    frontmatterAuthor: '',
    frontmatterType: 'note',
    frontmatterTags: '工具/{platform}'
};

/** 按钮可见性字段定义（与 popup.js 保持同步） */
const BV_FIELDS = ['saveObsidian', 'downloadMd', 'saveAll', 'downloadAll', 'aiOrganize'];

/** 工具函数：获取设置（含遗留 zk* 键到 frontmatter* 的防御性归一） */
function getSettings() {
    return new Promise((resolve) => {
        // 用 null 读取实际存储的全部键，以便区分“未存储”与“默认值”
        chrome.storage.local.get(null, (raw) => {
            const merged = { ...DEFAULT_SETTINGS, ...raw };
            // 遗留键归一（background 迁移未跑时的兵底）：仅当新键未存储时采用旧值
            if (raw && raw.frontmatterEnabled === undefined) {
                if (raw.zkEnabled !== undefined) merged.frontmatterEnabled = raw.zkEnabled;
                if (raw.zkAuthor !== undefined) merged.frontmatterAuthor = raw.zkAuthor;
                if (raw.zkNoteType !== undefined) merged.frontmatterType = raw.zkNoteType;
                if (raw.zkEnabled === true && raw.zkRelativePath && !raw.vaultRelativePath) {
                    merged.vaultRelativePath = raw.zkRelativePath;
                }
            }
            resolve(merged);
        });
    });
}

/** Turndown 配置 */
const turndownService = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced'
});

// 覆盖默认的转义规则，防止在标题中对数字点号进行转义
const originalEscape = turndownService.escape;
turndownService.escape = function (string) {
    // 先执行原有的转义
    let escaped = originalEscape.call(this, string);
    // 专门修复被错误转义的数字序号（例如 1\. 恢复为 1.）
    // 特别是针对标题行的情况
    return escaped.replace(/(\d+)\\(\.)/g, '$1$2');
};

const gfm = turndownPluginGfm.gfm;
turndownService.use(gfm);

// 增加表格单元格换行处理规则：防止单元格内的换行破坏 Markdown 表格结构
turndownService.addRule('tableCellLineBreak', {
    filter: ['th', 'td'],
    replacement: function (content, node) {
        // 将单元格内容中的换行符替换为 <br> 标签
        const cleanedContent = content.trim()
            .replace(/\n\s*\n/g, '<br>') // 将双换行转为 <br>
            .replace(/\n/g, '<br>');      // 将单换行转为 <br>
        
        // 检查是否是当前行的第一个单元格
        // 如果是第一个单元格，需要在前面补上 "|"
        const isFirstCell = node.previousElementSibling === null;
        return (isFirstCell ? '| ' : ' ') + cleanedContent + ' |';
    }
});

// 增加数学公式处理规则：从 data-math 属性提取 LaTeX 源码
turndownService.addRule('mathFormula', {
    filter: (node) => node.hasAttribute('data-math'),
    replacement: (content, node) => {
        const math = node.getAttribute('data-math');
        if (!math) return content;
        
        // 判断是块级公式还是行内公式
        const isBlock = node.classList.contains('math-block') || node.tagName === 'DIV';
        return isBlock ? `\n\n$$\n${math}\n$$\n\n` : `$${math}$`;
    }
});

turndownService.addRule('fencedCodeBlock', {
    filter: (node) => node.nodeName === 'PRE' && node.firstElementChild && node.firstElementChild.nodeName === 'CODE',
    replacement: (content, node) => {
        const className = node.firstElementChild.className || '';
        const match = className.match(/language-(\S+)/);
        const language = match ? match[1] : '';
        const code = node.firstElementChild.textContent || '';
        // 增加额外的空行，确保在转换后的 Markdown 中代码块前后都有明显的间隔
        return `\n\n\n\`\`\`${language}\n${code.trim()}\n\`\`\`\n\n\n`;
    }
});

/** 平台适配定义 */
const PLATFORMS = {
    gemini: {
        name: 'Gemini',
        match: () => window.location.hostname.includes('gemini.google.com'),
        /**
         * 获取 Gemini 当前会话标题（多重兼容策略）
         * 策略优先级：笔记本检测(document.title) → DOM 选择器 → 侧边栏活跃项 → document.title 解析 → 首条用户提问
         * @returns {string} 会话标题或默认值
         */
        getChatTitle: () => {
            // 策略0：笔记本场景检测 — 在笔记本中查看对话时，DOM 选择器会匹配到笔记本名称而非原始对话主题
            // 此时 document.title（浏览器标签页标题）包含真实的对话主题，应优先使用
            const isNotebook = /\/notebook/i.test(window.location.pathname)
                || !!document.querySelector('[data-test-id*="notebook"], [class*="notebook-title"], [aria-label*="notebook" i], [aria-label*="笔记本"]');
            if (isNotebook) {
                const nbTitle = document.title.replace(/\s*[-–—|]\s*(Google\s*)?Gemini.*$/i, '').trim();
                if (nbTitle && nbTitle !== 'Gemini' && nbTitle !== 'Google Gemini' && nbTitle !== 'New chat' && nbTitle !== '新对话') {
                    return nbTitle;
                }
                // 笔记本模式下 document.title 解析失败，回退到首条用户提问
                const nbFirstQuery = document.querySelector('user-query, [data-message-author-role="user"]');
                if (nbFirstQuery) {
                    const queryText = nbFirstQuery.textContent.trim().replace(/\s+/g, ' ');
                    if (queryText) return queryText.length > 30 ? queryText.substring(0, 30) + '...' : queryText;
                }
                return '';
            }

            // 策略1：尝试多种 DOM 选择器（覆盖不同版本的 Gemini UI）
            const selectors = [
                '[data-test-id="conversation-title"]',
                'a[aria-current="page"] [class*="title"]',
                'a[aria-current="page"] [class*="name"]',
                '[aria-current="page"] .gds-label-m',
                '[aria-current="page"] .gds-title-s',
                'h2[class*="title"]',
                'h1[class*="title"]:not(.cdk-visually-hidden):not(.gds-display-s)',
                '[class*="conversation-title"]',
                '[class*="chat-title"]',
                'conversation-item [class*="title"]',
                'conversation-item .gds-label-m',
                '[data-active] [class*="title"]',
                '[aria-selected="true"] [class*="title"]'
            ];
            for (const sel of selectors) {
                const el = document.querySelector(sel);
                if (el) {
                    const text = el.textContent.trim();
                    // 过滤掉无意义的标题（如导航区段标题"对话"）
                    if (text && text !== '对话' && text !== 'Conversations' && text !== 'Chat' && text !== 'Chats') {
                        return text;
                    }
                }
            }

            // 策略2：在侧边栏中查找当前活跃的对话链接，取其文本
            const activeLink = document.querySelector('side-navigation-v2 a[aria-current="page"], [class*="sidenav"] a[aria-current="page"], nav a[aria-current="page"]');
            if (activeLink) {
                const text = activeLink.textContent.trim();
                if (text && text !== '对话' && text !== '发起新对话' && text !== 'New chat') {
                    return text;
                }
            }

            // 策略3：从 document.title 解析（去除 Gemini 平台后缀）
            const pageTitle = document.title.replace(/\s*[-–—|]\s*(Google\s*)?Gemini.*$/i, '').trim();
            if (pageTitle && pageTitle !== 'Gemini' && pageTitle !== 'Google Gemini' && pageTitle !== 'New chat' && pageTitle !== '新对话') {
                return pageTitle;
            }

            // 策略4：终极回退——提取首条用户提问的前30个字符作为标题
            const firstQuery = document.querySelector('user-query, [data-message-author-role="user"]');
            if (firstQuery) {
                const queryText = firstQuery.textContent.trim().replace(/\s+/g, ' ');
                if (queryText) {
                    return queryText.length > 30 ? queryText.substring(0, 30) + '...' : queryText;
                }
            }

            return '';
        },
        /**
         * 获取页面中的复制按钮，使用多重兼容策略（属性、Aria标签及图标文本内容匹配）
         * @returns {Array<HTMLElement>} 复制按钮节点数组
         */
        getCopyButtons: () => {
            // 限制只在 AI 回复容器中查找复制按钮，防止出现在用户发送的消息下方
            const aiContainers = Array.from(document.querySelectorAll('model-response, [data-message-author-role="model"], [data-message-author-role="assistant"]'));
            if (aiContainers.length === 0) return [];
            
            // 1. 尝试使用 data-test-id、data-testid 及自定义标签名
            let btns = [];
            aiContainers.forEach(container => {
                const found = container.querySelectorAll(
                    'button[data-test-id="copy-button"], button[data-testid="copy-button"], copy-button > button, copy-button button'
                );
                btns.push(...Array.from(found));
            });
            if (btns.length > 0) return btns;

            // 2. 尝试使用常见语言的 aria-label 属性匹配
            const ariaSelectors = [
                'button[aria-label*="Copy" i]',
                'button[aria-label*="copy" i]',
                'button[aria-label*="复制"]',
                'button[aria-label*="複製"]',
                'button[aria-label*="コピー"]',
                'button[aria-label*="복사"]',
                '[role="button"][aria-label*="Copy" i]',
                '[role="button"][aria-label*="复制"]'
            ];
            for (const selector of ariaSelectors) {
                const candidates = [];
                aiContainers.forEach(container => {
                    const elements = container.querySelectorAll(selector);
                    if (elements.length > 0) {
                        candidates.push(...Array.from(elements));
                    }
                });
                if (candidates.length > 0) return candidates;
            }

            // 3. 终极匹配：在 model-response 内部查找包含 "content_copy" 标志文本的按钮元素
            const candidates = [];
            aiContainers.forEach(res => {
                const buttons = res.querySelectorAll('button, [role="button"]');
                buttons.forEach(btn => {
                    const text = (btn.textContent || '').trim();
                    if (text.includes('content_copy') || text.toLowerCase() === 'copy') {
                        candidates.push(btn);
                        return;
                    }
                    const iconEl = btn.querySelector('mat-icon, .mat-icon, google-symbols, .google-symbols, lumi-symbols, .lumi-symbols, svg');
                    if (iconEl) {
                        const iconText = (iconEl.textContent || '').trim();
                        if (iconText.includes('content_copy') || iconText.toLowerCase() === 'copy') {
                            candidates.push(btn);
                            return;
                        }
                    }
                });
            });
            return Array.from(new Set(candidates));
        },
        /**
         * 获取复制按钮对应的操作栏容器
         * @param {HTMLElement} btn - 复制按钮元素
         * @returns {HTMLElement} 操作栏容器节点
         */
        getActionBar: (btn) => btn.closest('.buttons-container-v2, .actions-container-v2, .more-menu-button-container, [role="toolbar"], .message-actions, message-actions') || btn.parentElement,
        /**
         * 检查操作栏中是否已经注入了保存/导出按钮（以 model-response 容器为单位进行防重校验）
         * @param {HTMLElement} actionBar - 操作栏元素
         * @returns {boolean} 是否已注入
         */
        hasInjected: (actionBar) => {
            const container = actionBar.closest('model-response, [data-message-author-role="model"], [data-message-author-role="assistant"]') || actionBar;
            return !!container.querySelector('[data-test-id="gemini-to-obsidian-btn"]');
        },
        inject: (copyBtn, actionBar, saveHandler, downloadHandler, saveAllHandler, downloadAllHandler, aiOrganizeHandler) => {
            const createBtn = (originalBtn, title, svgPath, id, handler, extraClass) => {
                const btn = originalBtn.cloneNode(true);
                btn.removeAttribute('id');
                btn.setAttribute('data-test-id', id);
                if (extraClass) btn.classList.add(extraClass);
                const interactive = btn;
                interactive.setAttribute('aria-label', title);
                interactive.title = title;
                interactive.removeAttribute('aria-describedby');
                interactive.removeAttribute('jslog');
                
                // 强制最外层按钮为正圆，并根据用户实测设置为 32px
                interactive.style.cssText = 'display: inline-flex !important; align-items: center !important; justify-content: center !important; visibility: visible !important; opacity: 1 !important; z-index: 10 !important; cursor: pointer !important; width: 32px !important; height: 32px !important; min-width: 32px !important; max-width: 32px !important; min-height: 32px !important; max-height: 32px !important; border-radius: 50% !important; margin: 0 !important; padding: 0 !important; box-sizing: border-box !important; flex: 0 0 32px !important; border: none !important; background: transparent !important; overflow: visible !important; position: relative !important;';
                
                const icon = btn.querySelector('mat-icon, .mat-icon, google-symbols, .google-symbols, lumi-symbols, .lumi-symbols, svg');
                if (icon) {
                    const svgNode = document.createElementNS("http://www.w3.org/2000/svg", "svg");
                    svgNode.setAttribute("viewBox", "0 0 16 16");
                    svgNode.setAttribute("width", "18");
                    svgNode.setAttribute("height", "18");
                    svgNode.setAttribute("fill", "currentColor");
                    svgNode.setAttribute("class", (icon.className || '').replace(/mat-ligature-font|google-symbols|lumi-symbols/g, '').trim());
                    // 仅设置 SVG 居中，不再干扰父容器
                    svgNode.style.cssText = 'display: block !important; margin: auto !important; flex-shrink: 0 !important; pointer-events: none !important;';
                    svgNode.innerHTML = `<path d="${svgPath}"></path>`;
                    icon.parentNode.replaceChild(svgNode, icon);
                }
                const label = btn.querySelector('.mdc-button__label');
                if (label) {
                    label.remove();
                }
                interactive.onclick = (e) => { e.preventDefault(); e.stopPropagation(); handler(); };
                return btn;
            };
            
            const pathObsidian = "M3 2v12h10V2H3zm1 1h8v10H4V3zm1 2v1h6V5H5zm0 2v1h6V7H5zm0 2v1h4V9H5z";
            const pathDownload = "M8 12l-4-4h2.5V3h3v5H12L8 12zM3 13v2h10v-2H3z";
            const pathAllObsidian = "M2 2v12h4V2H2zm1 1h2v10H3V3zm1 1v1h1V4H4zm0 2v1h1V6H4zm5-4v12h4V2H9zm1 1h2v10H10V3zm1 1v1h1V4h-1zm0 2v1h1V6h-1z";
            const pathAllDownload = "M8 10l-4-4h2V1h4v5h2L8 10zM1 11v3h14v-3H1zm1 1h12v1H2v-1z";

            const obBtn = createBtn(copyBtn, chrome.i18n.getMessage('saveToObsidian') || 'Save to Obsidian', pathObsidian, 'gemini-to-obsidian-btn', () => saveHandler(actionBar));
            const dlBtn = createBtn(copyBtn, chrome.i18n.getMessage('downloadAsMd') || 'Download MD', pathDownload, 'gemini-download-md-btn', () => downloadHandler(actionBar));
            const obAllBtn = createBtn(copyBtn, chrome.i18n.getMessage('saveAllToObsidian') || '导出全量对话到Obsidian', pathAllObsidian, 'gemini-save-all-btn', saveAllHandler, 'gourd-full-export');
            const dlAllBtn = createBtn(copyBtn, chrome.i18n.getMessage('downloadAllAsMd') || '下载全量对话到markdown', pathAllDownload, 'gemini-download-all-btn', downloadAllHandler, 'gourd-full-export');
            const pathAiOrganize = "M8 1.5 l1.8 4.7 4.7 1.8 -4.7 1.8 -1.8 4.7 -1.8 -4.7 -4.7 -1.8 4.7 -1.8 z";
            const aiBtn = createBtn(copyBtn, chrome.i18n.getMessage('aiOrganize') || 'AI整理', pathAiOrganize, 'gemini-ai-organize-btn', aiOrganizeHandler, 'gourd-ai-organize');
            
            // 直接将按钮插入到复制按钮后面，不再使用 wrapper 容器以减少布局干扰
            const outmostBtn = copyBtn.closest('copy-button') || copyBtn;
            outmostBtn.insertAdjacentElement('afterend', obAllBtn);
            outmostBtn.insertAdjacentElement('afterend', dlAllBtn);
            outmostBtn.insertAdjacentElement('afterend', obBtn);
            outmostBtn.insertAdjacentElement('afterend', dlBtn);
            outmostBtn.insertAdjacentElement('afterend', aiBtn);

            // 为按钮添加可见性控制所需的 class（Gemini）
            obBtn.classList.add('gourd-save-obsidian');
            dlBtn.classList.add('gourd-download-md');
            obAllBtn.classList.add('gourd-save-all');
            dlAllBtn.classList.add('gourd-download-all');

            // 确保操作栏容器链的可见性（防御性编程，覆盖 Gemini 默认隐藏行为）
            let parent = outmostBtn.parentElement;
            while (parent && !parent.matches('model-response, response-container')) {
                if (parent.matches('.buttons-container-v2, .actions-container-v2, message-actions, .message-actions, [role="toolbar"]')) {
                    parent.style.setProperty('opacity', '1', 'important');
                    parent.style.setProperty('visibility', 'visible', 'important');
                    parent.style.setProperty('display', 'flex', 'important');
                    parent.style.setProperty('pointer-events', 'auto', 'important');
                }
                parent = parent.parentElement;
            }
        },
        getContentNode: (actionBar) => {
            let currentEl = actionBar;
            while (currentEl && currentEl !== document.body) {
                if (!currentEl.parentElement) break;
                const contentEl = currentEl.parentElement.querySelector('[id*="model-response-message-content"], message-content, .markdown, .markdown-main-panel, .response-content, response-element');
                if (contentEl) return contentEl;
                currentEl = currentEl.parentElement;
            }
            return null;
        },
        cleanDOM: (clone) => {
            // 1. 强力移除 Gemini 新版“思路”展示相关的按钮、状态及其容器（显示思路/隐藏思路/正在思考等）
            clone.querySelectorAll('button, div, span, [class*="thinking"], [class*="thought"]').forEach(el => {
                const text = el.textContent.trim();
                // 移除带特定文本的按钮或标签
                if (text === '显示思路' || text === '隐藏思路' || text === 'Show thinking' || text === 'Hide thinking' || text === '正在思考...' || text === 'Thinking...') {
                    el.remove();
                }
            });
            // 递归移除包含“思路”标题的整个详情容器（通常是 Gemini 的思路折叠区）
            clone.querySelectorAll('details, .thought-container, [data-test-id*="thought"]').forEach(el => el.remove());

            // 2. 移除 aria-label 或文本内容中包含“Gemini 说”、“你说”等冗余的角色标识
            // 这些通常是屏幕阅读器辅助标签，会被 turndown 误识别为文本内容
            clone.querySelectorAll('.aria-label-only, .v-aria-label, [aria-label*="说"], [aria-label*="said"]').forEach(el => el.remove());
            clone.querySelectorAll('h1, h2, h3, h4, .author-name, [id*="author"]').forEach(el => {
                const text = el.textContent.trim();
                if (text.includes('Gemini') || text === '你说' || text === 'You') {
                    el.remove();
                }
            });

            // 3. 移除代码块冗余 Header（Gemini 原生自带的复制按钮栏）
            clone.querySelectorAll('pre').forEach(pre => {
                let current = pre, header = null;
                for (let i = 0; i < 3 && current && current !== clone; i++) { if (current.previousElementSibling) { header = current.previousElementSibling; break; } current = current.parentElement; }
                if (header && ['DIV', 'SPAN', 'HEADER'].includes(header.nodeName)) {
                    let firstLine = header.textContent.trim().split(/\n/)[0].trim();
                    if (firstLine.length < 30) {
                        let lang = (firstLine.match(/^[a-zA-Z0-9_+#-]+/) || [''])[0].toUpperCase();
                        if (lang && !/^\d+$/.test(lang)) { const codeEl = pre.querySelector('code'); if (codeEl) codeEl.className = `language-${lang}`; }
                        header.remove();
                    }
                }
            });

            // 4. 清理 li 中多余的 p 标签（优化 Markdown 转换，防止出现多余空行）
            clone.querySelectorAll('li p').forEach(p => { const span = document.createElement('span'); span.innerHTML = p.innerHTML; p.parentNode.replaceChild(span, p); });

            // 5. 移除底部“导出到 Google 表格”等干扰项
            clone.querySelectorAll('*').forEach(el => {
                const text = el.textContent.trim();
                if ((text === '导出到 Google 表格' || text === 'Export to Sheets') && el.parentElement) {
                    let current = el; while (current && current !== clone && current.textContent.trim() === text) { const parent = current.parentElement; current.remove(); current = parent; }
                }
            });
        },
        /**
         * 获取所有对话轮次节点，用于全量提取
         * 支持最新的包含 model 和 user role 属性的节点，并向前检索对应的用户问题
         * @returns {Array<{userNode: HTMLElement, aiNode: HTMLElement, anchorNode: HTMLElement}>} 对话轮次信息数组
         */
        getRoundNodes: () => {
            const aiNodes = document.querySelectorAll('model-response, [data-message-author-role="model"], [data-message-author-role="assistant"]');
            const rounds = [];
            aiNodes.forEach(aiNode => {
                // 向前查找对应的 user-query
                let userQuery = null;
                let sibling = aiNode.previousElementSibling;
                while (sibling) {
                    const tagName = (sibling.tagName || '').toLowerCase();
                    const isUser = tagName === 'user-query' || 
                                   sibling.getAttribute('data-message-author-role') === 'user' ||
                                   sibling.getAttribute('data-author') === 'user';
                    if (isUser) {
                        userQuery = sibling;
                        break;
                    }
                    sibling = sibling.previousElementSibling;
                }
                rounds.push({ userNode: userQuery, aiNode: aiNode, anchorNode: aiNode });
            });
            return rounds;
        },
        /**
         * 提取单轮对话中用户问题的内容节点
         * @param {HTMLElement} userNode - 用户提问节点
         * @returns {HTMLElement} 用户提问内容节点
         */
        getUserContentNode: (userNode) => {
            if (!userNode) return null;
            return userNode.querySelector('.user-query-content, [class*="query-content"]') || userNode;
        },
        /**
         * 提取单轮对话中 AI 回答的内容节点
         * @param {HTMLElement} aiNode - AI 回答节点
         * @returns {HTMLElement} AI 回答内容节点
         */
        getAIContentNode: (aiNode) => {
            if (!aiNode) return null;
            return aiNode.querySelector('[id*="model-response-message-content"]') || aiNode;
        }
    },
    deepseek: {
        name: 'DeepSeek',
        match: () => window.location.hostname.includes('chat.deepseek.com'),
        /**
         * 获取 DeepSeek 当前会话标题
         * @returns {string} 会话标题或默认值
         */
        getChatTitle: () => document.querySelector('.afa34042, .e37a04e4, .e0a1edb7, div[tabindex="0"][style="outline: none;"]')?.textContent.trim() || document.title.replace(/ - DeepSeek.*$/, '').trim(),
        getCopyButtons: () => Array.from(document.querySelectorAll('.ds-button')).filter(btn => {
            const isCopyBtn = btn.querySelector('svg')?.innerHTML.includes('M6.1492');
            if (!isCopyBtn) return false;
            // 排除代码块顶栏的复制按钮（位于正文 .ds-markdown / 代码块内），仅保留消息级操作栏按钮
            if (btn.closest('.ds-markdown, .ds-assistant-message-main-content, [class*="md-code-block"]')) return false;
            
            // 向上溯源：确认该按钮所在的上下文环境是否存在 AI 回复内容 (.ds-markdown)
            // 只有 AI 回复才有 markdown 容器，用户提问通常没有，以此区分
            let cur = btn.parentElement;
            let foundAIContent = false;
            for (let i = 0; i < 10 && cur && cur !== document.body; i++) {
                if (cur.querySelector('.ds-markdown')) {
                    foundAIContent = true;
                    break;
                }
                cur = cur.parentElement;
            }
            return foundAIContent;
        }),
        getActionBar: (btn) => btn.parentElement,
        hasInjected: (actionBar) => actionBar.querySelector('[data-test-id="ai-to-obsidian-btn"]'),
        inject: (copyBtn, actionBar, saveHandler, downloadHandler, saveAllHandler, downloadAllHandler, aiOrganizeHandler) => {
            const createBtn = (originalBtn, title, svgPath, id, handler, extraClass) => {
                const btn = originalBtn.cloneNode(true); btn.removeAttribute('id'); btn.setAttribute('data-test-id', id); btn.title = title; btn.setAttribute('aria-label', title);
                if (extraClass) btn.classList.add(extraClass);
                const svg = btn.querySelector('svg'); if (svg) svg.innerHTML = `<path d="${svgPath}" fill="currentColor"></path>`;
                btn.onclick = (e) => { e.preventDefault(); e.stopPropagation(); handler(); };
                return btn;
            };
            // 单条导出按钮
            const obBtn = createBtn(copyBtn, chrome.i18n.getMessage('saveToObsidian'), "M2 2v12h10V2H2zm1 1h8v10H3V3zm1 2v1h6V5H4zm0 2v1h6V7H4zm0 2v1h4V9H4z", 'ai-to-obsidian-btn', () => saveHandler(actionBar));
            const dlBtn = createBtn(copyBtn, chrome.i18n.getMessage('downloadAsMd'), "M8 12l-4-4h2.5V3h3v5H12L8 12zM3 13v2h10v-2H3z", 'ai-download-md-btn', () => downloadHandler(actionBar));
            // 全量导出按钮（受 showRoundButtons 设置控制）
            const obAllBtn = createBtn(copyBtn, chrome.i18n.getMessage('saveAllToObsidian') || '导出全量对话到Obsidian', "M1 2v12h4V2H1zm1 1h2v10H2V3zm1 1v1h1V4H3zm0 2v1h1V6H3zm5-4v12h4V2H8zm1 1h2v10H9V3zm1 1v1h1V4h-1zm0 2v1h1V6h-1z", 'ai-save-all-btn', saveAllHandler, 'gourd-full-export');
            const dlAllBtn = createBtn(copyBtn, chrome.i18n.getMessage('downloadAllAsMd') || '下载全量对话到markdown', "M8 10l-4-4h2V1h4v5h2L8 10zM1 11v3h14v-3H1zm1 1h12v1H2v-1z", 'ai-download-all-btn', downloadAllHandler, 'gourd-full-export');
            const aiBtn = createBtn(copyBtn, chrome.i18n.getMessage('aiOrganize') || 'AI整理', "M8 1.5 l1.8 4.7 4.7 1.8 -4.7 1.8 -1.8 4.7 -1.8 -4.7 -4.7 -1.8 4.7 -1.8 z", 'deepseek-ai-organize-btn', aiOrganizeHandler, 'gourd-ai-organize');
            copyBtn.insertAdjacentElement('afterend', obAllBtn);
            copyBtn.insertAdjacentElement('afterend', dlAllBtn);
            copyBtn.insertAdjacentElement('afterend', obBtn);
            copyBtn.insertAdjacentElement('afterend', dlBtn);
            copyBtn.insertAdjacentElement('afterend', aiBtn);
            // 为按钮添加可见性控制所需的 class（DeepSeek/Kimi/Doubao/Qianwen/Minimax）
            obBtn.classList.add('gourd-save-obsidian');
            dlBtn.classList.add('gourd-download-md');
            obAllBtn.classList.add('gourd-save-all');
            dlAllBtn.classList.add('gourd-download-all');
        },
        getContentNode: (actionBar) => {
            // 新版 DeepSeek 将"思考过程/搜索UI"与答案分离；答案主体为 .ds-assistant-message-main-content
            const msg = actionBar.closest('.ds-message');
            if (msg) {
                const main = msg.querySelector('.ds-assistant-message-main-content');
                if (main) return main;
            }
            // 兜底：向上查找并取最后一个 .ds-markdown
            let currentEl = actionBar;
            while (currentEl && currentEl !== document.body) { const parent = currentEl.parentElement; if (!parent) break; const mdNodes = Array.from(parent.querySelectorAll('.ds-markdown')); if (mdNodes.length > 0) return mdNodes[mdNodes.length - 1]; currentEl = parent; }
            return null;
        },
        cleanDOM: (clone) => {
            clone.querySelectorAll('button, [role="button"], svg').forEach(n => n.remove());
            clone.querySelectorAll('pre').forEach(pre => {
                let current = pre, header = null;
                for (let i = 0; i < 3 && current && current !== clone; i++) { if (current.previousElementSibling) { header = current.previousElementSibling; break; } current = current.parentElement; }
                let lang = ''; if (header && ['DIV', 'SPAN', 'HEADER'].includes(header.nodeName)) {
                    let firstLine = header.textContent.trim().split(/\n/)[0].trim();
                    if (firstLine.length < 30) { const langMatch = firstLine.match(/^[a-zA-Z0-9_+#-]+/); if (langMatch && !/^\d+$/.test(langMatch[0]) && !['复制', '下载', 'copy'].includes(langMatch[0].toLowerCase())) lang = langMatch[0].toUpperCase(); header.remove(); }
                }
                const codeEl = document.createElement('code'); if (lang) codeEl.className = `language-${lang}`; codeEl.textContent = pre.textContent; pre.innerHTML = ''; pre.appendChild(codeEl);
            });
            clone.querySelectorAll('li p').forEach(p => { const span = document.createElement('span'); span.innerHTML = p.innerHTML; p.parentNode.replaceChild(span, p); });
            clone.querySelectorAll('a').forEach(a => {
                const text = a.textContent.trim(); if (/^\[?\-?\s*\d+\]?$/.test(text)) { let num = text.replace(/[^0-9]/g, ''); a.textContent = `🔗${num}`; if (!a.closest('sup')) { const sup = document.createElement('sup'); a.parentNode.insertBefore(sup, a); sup.appendChild(a); } }
            });
        },
        /** 获取所有对话轮次节点 */
        getRoundNodes: () => {
            const allMessages = document.querySelectorAll('.ds-message');
            const rounds = [];
            let currentUser = null;
            allMessages.forEach(node => {
                if (!node.querySelector('.ds-markdown')) {
                    currentUser = node;
                } else if (node.querySelector('.ds-markdown') && currentUser) {
                    rounds.push({ userNode: currentUser, aiNode: node, anchorNode: node });
                    currentUser = null;
                }
            });
            return rounds;
        },
        getUserContentNode: (userNode) => userNode,
        getAIContentNode: (aiNode) => aiNode.querySelector('.ds-assistant-message-main-content') || aiNode
    },
    kimi: {
        name: 'Kimi',
        match: () => window.location.hostname.includes('kimi.moonshot.cn') || window.location.hostname.includes('kimi.com'),
        /** 从页面头部 h2 获取聊天标题，降级用页面 title */
        getChatTitle: () => {
            const h2 = document.querySelector('.chat-header-content h2');
            if (h2) return h2.textContent.trim();
            return document.title.replace(/ - Kimi.*$/, '').trim();
        },
        /** 查找 AI 回复操作栏中的可靠锚点按钮 */
        getCopyButtons: () => {
            return Array.from(document.querySelectorAll('.segment-assistant-actions-content, .segment-assistant-actions, .segment-user-actions'))
                .map(bar => bar.querySelector('.icon-button') || bar.lastElementChild)
                .filter(Boolean);
        },
        /** 操作栏是复制按钮的父容器 .segment-assistant-actions-content */
        getActionBar: (btn) => btn.closest('.segment-assistant-actions-content'),
        /** 检查操作栏中是否已注入导出按钮 */
        hasInjected: (actionBar) => actionBar.querySelector('[data-test-id="kimi-to-obsidian-btn"]'),
        /** 注入单条导出 + 全量导出按钮到 Kimi 操作栏 */
        inject: (copyBtn, actionBar, saveHandler, downloadHandler, saveAllHandler, downloadAllHandler, aiOrganizeHandler) => {
            /**
             * 创建一个与 Kimi 原生 icon-button 形态一致的按钮
             * @param {string} title - 按钮 tooltip
             * @param {string} svgPath - SVG path d 属性
             * @param {string} id - data-test-id
             * @param {Function} handler - 点击回调
             * @param {string} [extraClass] - 额外 CSS 类名
             */
            const createBtn = (title, svgPath, id, handler, extraClass) => {
                const btn = document.createElement('div');
                btn.className = 'icon-button';
                if (extraClass) btn.classList.add(extraClass);
                btn.style.cssText = 'height: 28px; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 4px; padding: 0 8px; border-radius: 4px;';
                btn.setAttribute('data-test-id', id);
                btn.title = title;
                btn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="${svgPath}"/></svg>`;
                btn.onclick = (e) => { e.preventDefault(); e.stopPropagation(); handler(); };
                return btn;
            };
            // 单条导出按钮
            const obBtn = createBtn(chrome.i18n.getMessage('saveToObsidian'), 'M2 2v12h10V2H2zm1 1h8v10H3V3zm1 2v1h6V5H4zm0 2v1h6V7H4zm0 2v1h4V9H4z', 'kimi-to-obsidian-btn', () => saveHandler(actionBar));
            const dlBtn = createBtn(chrome.i18n.getMessage('downloadAsMd'), 'M8 12l-4-4h2.5V3h3v5H12L8 12zM3 13v2h10v-2H3z', 'kimi-download-md-btn', () => downloadHandler(actionBar));
            // 全量导出按钮
            const obAllBtn = createBtn(chrome.i18n.getMessage('saveAllToObsidian') || '导出全量对话到Obsidian', 'M1 2v12h4V2H1zm1 1h2v10H2V3zm1 1v1h1V4H3zm0 2v1h1V6H3zm5-4v12h4V2H8zm1 1h2v10H9V3zm1 1v1h1V4h-1zm0 2v1h1V6h-1z', 'kimi-save-all-btn', saveAllHandler, 'gourd-full-export');
            const dlAllBtn = createBtn(chrome.i18n.getMessage('downloadAllAsMd') || '下载全量对话到markdown', 'M8 10l-4-4h2V1h4v5h2L8 10zM1 11v3h14v-3H1zm1 1h12v1H2v-1z', 'kimi-download-all-btn', downloadAllHandler, 'gourd-full-export');
            const aiBtn = createBtn(chrome.i18n.getMessage('aiOrganize') || 'AI整理', 'M8 1.5 l1.8 4.7 4.7 1.8 -4.7 1.8 -1.8 4.7 -1.8 -4.7 -4.7 -1.8 4.7 -1.8 z', 'kimi-ai-organize-btn', aiOrganizeHandler, 'gourd-ai-organize');
            // 插入到复制按钮后面
            copyBtn.insertAdjacentElement('afterend', obAllBtn);
            copyBtn.insertAdjacentElement('afterend', dlAllBtn);
            copyBtn.insertAdjacentElement('afterend', obBtn);
            copyBtn.insertAdjacentElement('afterend', dlBtn);
            copyBtn.insertAdjacentElement('afterend', aiBtn);
            // 为按钮添加可见性控制所需的 class（DeepSeek/Kimi/Doubao/Qianwen/Minimax）
            obBtn.classList.add('gourd-save-obsidian');
            dlBtn.classList.add('gourd-download-md');
            obAllBtn.classList.add('gourd-save-all');
            dlAllBtn.classList.add('gourd-download-all');
        },
        /** 从操作栏向上回溯找到 AI 回复的 markdown 内容区域 */
        getContentNode: (actionBar) => {
            // 一条回复可能被 .container-block 卡片分隔成多个 .markdown-container，
            // 返回包含全部 markdown 块的 .segment-content-box，避免只取到前半段
            const segContent = actionBar.closest('.segment-content') || actionBar.closest('[class*="segment"]');
            if (segContent) {
                return segContent.querySelector('.segment-content-box') || segContent.querySelector('.markdown-container') || segContent.querySelector('.markdown') || segContent;
            }
            return null;
        },
        /** Kimi 特定 DOM 清理：移除操作按钮、代码块头部复制按钮、搜索结果卡片等 */
        cleanDOM: (clone) => {
            clone.querySelectorAll('.segment-assistant-actions, .segment-user-actions, .icon-button, .simple-button, .toolcall-container, .okc-cards-container, .container-block, svg, button').forEach(n => n.remove());
            // 清理代码块头部（保留代码内容）
            clone.querySelectorAll('.segment-code-header').forEach(h => h.remove());
            // 处理代码块：提取纯文本到 <pre><code> 结构
            clone.querySelectorAll('.segment-code').forEach(codeBlock => {
                const lang = codeBlock.querySelector('.segment-code-lang')?.textContent.trim() || '';
                const codeContent = codeBlock.querySelector('.segment-code-content code, .segment-code-content pre');
                if (codeContent) {
                    const pre = document.createElement('pre');
                    const code = document.createElement('code');
                    if (lang) code.className = `language-${lang}`;
                    code.textContent = codeContent.textContent;
                    pre.appendChild(code);
                    codeBlock.parentNode.replaceChild(pre, codeBlock);
                }
            });
        },
        /** 获取所有用户-AI对话轮次节点（Kimi 使用 .segment-content 包裹） */
        getRoundNodes: () => {
            const allSegments = document.querySelectorAll('.segment-content');
            const rounds = [];
            let currentUser = null;
            allSegments.forEach(seg => {
                if (seg.querySelector('.user-content')) {
                    currentUser = seg;
                } else if (seg.querySelector('.markdown-container') && currentUser) {
                    rounds.push({ userNode: currentUser, aiNode: seg, anchorNode: seg });
                    currentUser = null;
                }
            });
            return rounds;
        },
        /** 提取用户消息的文本内容 */
        getUserContentNode: (node) => node.querySelector('.user-content') || node,
        /** 提取 AI 回复的 markdown 内容 */
        getAIContentNode: (node) => node.querySelector('.segment-content-box') || node.querySelector('.markdown-container') || node.querySelector('.markdown') || node
    },
    doubao: {
        name: 'Doubao',
        match: () => window.location.hostname.includes('www.doubao.com'),
        /** 获取聊天标题：从页面 title 或侧边栏提取 */
        getChatTitle: () => {
            return document.title.replace(/ - 豆包.*$/, '').trim();
        },
        /** 查找 AI 回复操作栏中的可靠锚点按钮 */
        getCopyButtons: () => {
            return Array.from(document.querySelectorAll('[data-testid="message_action_bar"], .message-action-button-main'))
                .map(bar => bar.querySelector('button') || bar.lastElementChild || bar)
                .filter(Boolean);
        },
        /** 操作栏是 .message-action-button-main 容器 */
        getActionBar: (btn) => btn.closest('.message-action-button-main') || btn.closest('[data-testid="message_action_bar"]') || btn.parentElement,
        /** 检查操作栏中是否已注入导出按钮 */
        hasInjected: (actionBar) => actionBar.querySelector('[data-test-id="doubao-to-obsidian-btn"]'),
        /** 注入单条导出 + 全量导出按钮 */
        inject: (copyBtn, actionBar, saveHandler, downloadHandler, saveAllHandler, downloadAllHandler, aiOrganizeHandler) => {
            /**
             * 创建一个与豆包原生操作按钮风格一致的按钮
             * @param {string} title - 按钮 tooltip
             * @param {string} svgPath - SVG path d 属性
             * @param {string} id - data-test-id
             * @param {Function} handler - 点击回调
             * @param {string} [extraClass] - 额外 CSS 类名
             */
            const createBtn = (title, svgPath, id, handler, extraClass) => {
                const btn = document.createElement('button');
                btn.className = copyBtn.className || 'message-action-button';
                if (extraClass) btn.classList.add(extraClass);
                btn.style.cssText = 'height: 24px; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 4px; padding: 0 8px; border:none; background:transparent; border-radius: 4px;';
                btn.setAttribute('data-test-id', id);
                btn.title = title;
                btn.type = 'button';
                btn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="${svgPath}"/></svg>`;
                btn.onclick = (e) => { e.preventDefault(); e.stopPropagation(); handler(); };
                return btn;
            };
            // 单条导出按钮
            const obBtn = createBtn(chrome.i18n.getMessage('saveToObsidian'), 'M2 2v12h10V2H2zm1 1h8v10H3V3zm1 2v1h6V5H4zm0 2v1h6V7H4zm0 2v1h4V9H4z', 'doubao-to-obsidian-btn', () => saveHandler(actionBar));
            const dlBtn = createBtn(chrome.i18n.getMessage('downloadAsMd'), 'M8 12l-4-4h2.5V3h3v5H12L8 12zM3 13v2h10v-2H3z', 'doubao-download-md-btn', () => downloadHandler(actionBar));
            // 全量导出按钮
            const obAllBtn = createBtn(chrome.i18n.getMessage('saveAllToObsidian') || '导出全量对话到Obsidian', 'M1 2v12h4V2H1zm1 1h2v10H2V3zm1 1v1h1V4H3zm0 2v1h1V6H3zm5-4v12h4V2H8zm1 1h2v10H9V3zm1 1v1h1V4h-1zm0 2v1h1V6h-1z', 'doubao-save-all-btn', saveAllHandler, 'gourd-full-export');
            const dlAllBtn = createBtn(chrome.i18n.getMessage('downloadAllAsMd') || '下载全量对话到markdown', 'M8 10l-4-4h2V1h4v5h2L8 10zM1 11v3h14v-3H1zm1 1h12v1H2v-1z', 'doubao-download-all-btn', downloadAllHandler, 'gourd-full-export');
            const aiBtn = createBtn(chrome.i18n.getMessage('aiOrganize') || 'AI整理', 'M8 1.5 l1.8 4.7 4.7 1.8 -4.7 1.8 -1.8 4.7 -1.8 -4.7 -4.7 -1.8 4.7 -1.8 z', 'doubao-ai-organize-btn', aiOrganizeHandler, 'gourd-ai-organize');
            // 插入到复制按钮后面
            copyBtn.insertAdjacentElement('afterend', obAllBtn);
            copyBtn.insertAdjacentElement('afterend', dlAllBtn);
            copyBtn.insertAdjacentElement('afterend', obBtn);
            copyBtn.insertAdjacentElement('afterend', dlBtn);
            copyBtn.insertAdjacentElement('afterend', aiBtn);
            // 为按钮添加可见性控制所需的 class（DeepSeek/Kimi/Doubao/Qianwen/Minimax）
            obBtn.classList.add('gourd-save-obsidian');
            dlBtn.classList.add('gourd-download-md');
            obAllBtn.classList.add('gourd-save-all');
            dlAllBtn.classList.add('gourd-download-all');
        },
        /** 从操作栏向上查找 AI 回复内容节点 */
        getContentNode: (actionBar) => {
            // 新版豆包移除了 message testid，正文根为 .md-box-root（其兄弟节点为思考折叠块/相关视频卡片，天然排除）
            // 从操作栏向上找到最近包含 .md-box-root 的祖先并返回该正文根
            let cur = actionBar;
            while (cur && cur !== document.body) {
                const parent = cur.parentElement;
                if (!parent) break;
                const md = parent.querySelector('.md-box-root');
                if (md) return md;
                cur = parent;
            }
            // 兜底：兼容旧结构
            const container = actionBar.closest('[data-testid="receive_message"]') || actionBar.closest('[data-testid="union_message"]') || actionBar.closest('[data-testid="message_container"]');
            if (container) {
                return container.querySelector('.md-box-root') || container.querySelector('.flow-markdown-body') || container.querySelector('[data-testid="message_text_content"]');
            }
            return null;
        },
        /** Doubao 特定 DOM 清理 */
        cleanDOM: (clone) => {
            clone.querySelectorAll('[data-testid="message_action_bar"], .message-action-button-main, button, svg, .semi-icon, [class*="action"]').forEach(n => n.remove());
            // 清理代码块头部复制按钮区域
            clone.querySelectorAll('[class*="code-block-header"], [class*="code-header"]').forEach(h => h.remove());
            // 处理代码块
            clone.querySelectorAll('pre').forEach(pre => {
                let header = pre.previousElementSibling;
                if (header && header.textContent.trim().length < 30) {
                    const langMatch = header.textContent.trim().match(/^[a-zA-Z0-9_+#-]+/);
                    if (langMatch) {
                        const codeEl = pre.querySelector('code');
                        if (codeEl) codeEl.className = `language-${langMatch[0]}`;
                        header.remove();
                    }
                }
            });
        },
        /** 获取对话轮次节点：遍历消息行 .v_list_row，按 send-msg 发送气泡/.md-box-root 区分用户与 AI 并配对 */
        getRoundNodes: () => {
            const rounds = [];
            let currentUser = null;
            document.querySelectorAll('.v_list_row').forEach(row => {
                if (!(row.innerText || '').trim()) return; // 跳过空白占位行
                if (row.querySelector('[class*="send-msg"]')) {
                    currentUser = row; // 用户提问（发送气泡）
                } else if (row.querySelector('.md-box-root')) {
                    rounds.push({ userNode: currentUser, aiNode: row, anchorNode: row }); // AI 回复，与前一条用户提问配对
                    currentUser = null;
                }
            });
            return rounds;
        },
        /** 提取用户消息文本内容 */
        getUserContentNode: (node) => node.querySelector('.md-box-root') || node.querySelector('[data-testid="message_text_content"]') || node.querySelector('.message-content') || node,
        /** 提取 AI 回复渲染的 markdown 内容 */
        getAIContentNode: (node) => node.querySelector('.md-box-root') || node.querySelector('.flow-markdown-body') || node.querySelector('[data-testid="message_text_content"]') || node
    },
    qianwen: {
        name: 'Qianwen',
        match: () => window.location.hostname.includes('www.qianwen.com') || window.location.hostname.includes('tongyi.aliyun.com'),
        /** 获取聊天标题 */
        getChatTitle: () => {
            // 尝试从侧边栏获取当前激活的对话标题
            const active = document.querySelector('[class*="bg-option"] .text-ellipsis');
            if (active) return active.textContent.trim();
            return document.title.replace(/ - 通义千问.*$/, '').trim();
        },
        /** 查找 AI 回复操作栏中的可靠锚点按钮 */
        getCopyButtons: () => {
            // 新版千问：AI 回答位于 .chat-answers-card-wrap，工具栏图标为 div.size-6.cursor-pointer
            return Array.from(document.querySelectorAll('.chat-answers-card-wrap'))
                .map(card => card.querySelector('div[class*="cursor-pointer"][class*="size-6"]'))
                .filter(Boolean);
        },
        /** 操作栏是含复制按钮的 leftArea 容器 */
        getActionBar: (btn) => btn.closest('.flex.items-center') || btn.parentElement,
        /** 检查操作栏中是否已注入导出按钮 */
        hasInjected: (actionBar) => (actionBar.closest('.chat-answers-card-wrap') || actionBar).querySelector('[data-test-id="qianwen-to-obsidian-btn"]'),
        /** 注入单条导出 + 全量导出按钮 */
        inject: (copyBtn, actionBar, saveHandler, downloadHandler, saveAllHandler, downloadAllHandler, aiOrganizeHandler) => {
            /**
             * 克隆千问原生工具栏图标按钮（div.size-6.cursor-pointer），仅替换其中的 SVG 图标以保持风格一致
             */
            const createBtn = (title, svgPath, id, handler, extraClass) => {
                const btn = copyBtn.cloneNode(true);
                btn.setAttribute('data-test-id', id);
                if (extraClass) btn.classList.add(extraClass);
                btn.title = title;
                btn.setAttribute('aria-label', title);
                btn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="${svgPath}"/></svg>`;
                btn.onclick = (e) => { e.preventDefault(); e.stopPropagation(); handler(); };
                return btn;
            };
            // 单条导出按钮
            const obBtn = createBtn(chrome.i18n.getMessage('saveToObsidian'), 'M2 2v12h10V2H2zm1 1h8v10H3V3zm1 2v1h6V5H4zm0 2v1h6V7H4zm0 2v1h4V9H4z', 'qianwen-to-obsidian-btn', () => saveHandler(actionBar));
            const dlBtn = createBtn(chrome.i18n.getMessage('downloadAsMd'), 'M8 12l-4-4h2.5V3h3v5H12L8 12zM3 13v2h10v-2H3z', 'qianwen-download-md-btn', () => downloadHandler(actionBar));
            // 全量导出按钮
            const obAllBtn = createBtn(chrome.i18n.getMessage('saveAllToObsidian') || '导出全量对话到Obsidian', 'M1 2v12h4V2H1zm1 1h2v10H2V3zm1 1v1h1V4H3zm0 2v1h1V6H3zm5-4v12h4V2H8zm1 1h2v10H9V3zm1 1v1h1V4h-1zm0 2v1h1V6h-1z', 'qianwen-save-all-btn', saveAllHandler, 'gourd-full-export');
            const dlAllBtn = createBtn(chrome.i18n.getMessage('downloadAllAsMd') || '下载全量对话到markdown', 'M8 10l-4-4h2V1h4v5h2L8 10zM1 11v3h14v-3H1zm1 1h12v1H2v-1z', 'qianwen-download-all-btn', downloadAllHandler, 'gourd-full-export');
            const aiBtn = createBtn(chrome.i18n.getMessage('aiOrganize') || 'AI整理', 'M8 1.5 l1.8 4.7 4.7 1.8 -4.7 1.8 -1.8 4.7 -1.8 -4.7 -4.7 -1.8 4.7 -1.8 z', 'qianwen-ai-organize-btn', aiOrganizeHandler, 'gourd-ai-organize');
            // 插入到工具栏中、复制按钮后面
            copyBtn.insertAdjacentElement('afterend', obAllBtn);
            copyBtn.insertAdjacentElement('afterend', dlAllBtn);
            copyBtn.insertAdjacentElement('afterend', obBtn);
            copyBtn.insertAdjacentElement('afterend', dlBtn);
            copyBtn.insertAdjacentElement('afterend', aiBtn);
            // 为按钮添加可见性控制所需的 class（DeepSeek/Kimi/Doubao/Qianwen/Minimax）
            obBtn.classList.add('gourd-save-obsidian');
            dlBtn.classList.add('gourd-download-md');
            obAllBtn.classList.add('gourd-save-all');
            dlAllBtn.classList.add('gourd-download-all');
        },
        /** 从操作栏向上查找对应的 AI 回复内容区 */
        getContentNode: (actionBar) => {
            // 新版千问：AI 正文为 .qk-markdown，位于 .chat-answers-card-wrap 内
            const card = actionBar.closest('.chat-answers-card-wrap');
            if (card) {
                // 优先取包含正文+文件卡片的答案主体（含 .qk-markdown 时），否则回退到纯 markdown
                const body = card.querySelector('.answer-common-card');
                if (body && body.querySelector('.qk-markdown')) return body;
                return card.querySelector('.qk-markdown') || card.querySelector('.tongyi-markdown');
            }
            const parent = actionBar.closest('[class*="content-"]') || actionBar.parentElement?.parentElement;
            return parent ? (parent.querySelector('.qk-markdown') || parent.querySelector('.tongyi-markdown')) : null;
        },
        /** Qianwen 特定 DOM 清理 */
        cleanDOM: (clone) => {
            // 文件卡片：提取文件名与大小，转为可读附件标注（千问未在 DOM 暴露下载 URL，无法生成可点击链接）
            clone.querySelectorAll('.report-file-item').forEach(item => {
                const nameEl = item.querySelector('.file-name');
                let name = nameEl ? nameEl.textContent.replace(/\s+/g, ' ').trim() : '';
                if (!name) return;
                if (name.length > 80) name = name.slice(0, 77) + '...';
                const sizeEl = item.querySelector('.file-size');
                const size = sizeEl ? sizeEl.textContent.trim() : '';
                const p = document.createElement('p');
                p.textContent = `📎 ${name}${size ? '（' + size + '）' : ''}`;
                if (item.parentNode) item.parentNode.replaceChild(p, item);
            });
            clone.querySelectorAll('button, svg, [class*="answerToolsContent"], [class*="leftArea"], [class*="rightArea"], [class*="copy"]').forEach(n => n.remove());
            // 清理代码块头部
            clone.querySelectorAll('[class*="code-toolbar"]').forEach(h => h.remove());
            // 处理代码块结构
            clone.querySelectorAll('pre').forEach(pre => {
                const codeEl = pre.querySelector('code');
                if (codeEl) {
                    // 提取语言标识
                    const langClass = Array.from(codeEl.classList).find(c => c.startsWith('language-'));
                    const newPre = document.createElement('pre');
                    const newCode = document.createElement('code');
                    if (langClass) newCode.className = langClass;
                    newCode.textContent = codeEl.textContent;
                    newPre.appendChild(newCode);
                    pre.parentNode.replaceChild(newPre, pre);
                }
            });
        },
        /** 获取对话轮次节点 */
        getRoundNodes: () => {
            // 新版千问：以 .chat-answers-card-wrap（AI 回答卡片）为锚点识别 AI 回复
            const rounds = [];
            document.querySelectorAll('.chat-answers-card-wrap').forEach(card => {
                rounds.push({ userNode: null, aiNode: card, anchorNode: card });
            });
            return rounds;
        },
        /** 提取用户消息内容 */
        getUserContentNode: (node) => node,
        /** 提取 AI 回复内容 */
        getAIContentNode: (node) => node.querySelector('.qk-markdown') || node.querySelector('.tongyi-markdown') || node
    },
    minimax: {
        name: 'Minimax',
        match: () => window.location.hostname.includes('agent.minimaxi.com'),
        /** 获取聊天标题：优先从对话顶栏取会话主题，回退 document.title */
        getChatTitle: () => {
            const topbar = document.querySelector('[data-testid="chat-topbar-root"]');
            if (topbar) {
                const span = topbar.querySelector('.text-body-strong') || topbar.querySelector('span.truncate') || topbar;
                // 翻译插件（沉浸式翻译/Cici 等）会注入译文导致文本重复：优先取原文节点，再兜底去重
                const origin = span.querySelector('[class*="translate_origin"], [class*="origin_node"]');
                let t = ((origin ? origin.textContent : span.textContent) || '').trim().replace(/\s+/g, ' ');
                const half = Math.floor(t.length / 2);
                if (t.length > 1 && t.length % 2 === 0 && t.slice(0, half) === t.slice(half)) t = t.slice(0, half);
                if (t) return t;
            }
            const dt = document.title.replace(/\s*[-|：:].*$/, '').replace(/MiniMax\s*Agent.*/i, '').trim();
            return /^MiniMax/i.test(dt) ? '' : dt;
        },
        /** 查找 AI 回复中的操作区可靠锚点 */
        getCopyButtons: () => {
            // 横向操作栏为 [data-testid="message-actions"](.flex.h-8)；锚点用其中的“复制按钮包裹”，
            // 使注入的按钮作为该横向行的兄弟节点排列，避免落进 display:block 的复制按钮包裹里竖排
            return Array.from(document.querySelectorAll('[data-msg-id]'))
                .filter(msg => msg.querySelector('.matrix-markdown'))
                .map(msg => {
                    const bar = msg.querySelector('[data-testid="message-actions"]') || msg.querySelector('.flex.h-8');
                    if (!bar) return null;
                    return bar.querySelector('[data-testid="message-copy-button"]') || bar.firstElementChild;
                })
                .filter(Boolean);
        },
        /** 操作栏是消息底部的操作区域 */
        getActionBar: (btn) => btn.closest('[data-testid="message-actions"]') || btn.closest('.flex.h-8') || btn.parentElement,
        /** 检查是否已注入 */
        hasInjected: (actionBar) => actionBar.querySelector('[data-test-id="minimax-to-obsidian-btn"]'),
        /** 注入单条导出 + 全量导出按钮 */
        inject: (copyBtn, actionBar, saveHandler, downloadHandler, saveAllHandler, downloadAllHandler, aiOrganizeHandler) => {
            /**
             * 创建一个与 MiniMax 风格一致的操作按钮
             */
            const createBtn = (title, svgPath, id, handler, extraClass) => {
                const btn = document.createElement('div');
                btn.className = 'md:hover:bg-bg_interaction_tertiary_hover flex min-h-7 min-w-7 items-center justify-center rounded-[8px] text-text_default_tertiary cursor-pointer gap-1 px-2';
                if (extraClass) btn.classList.add(extraClass);
                btn.setAttribute('data-test-id', id);
                btn.title = title;
                btn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="${svgPath}"/></svg>`;
                btn.onclick = (e) => { e.preventDefault(); e.stopPropagation(); handler(); };
                return btn;
            };
            // 单条导出按钮
            const obBtn = createBtn(chrome.i18n.getMessage('saveToObsidian'), 'M2 2v12h10V2H2zm1 1h8v10H3V3zm1 2v1h6V5H4zm0 2v1h6V7H4zm0 2v1h4V9H4z', 'minimax-to-obsidian-btn', () => saveHandler(actionBar));
            const dlBtn = createBtn(chrome.i18n.getMessage('downloadAsMd'), 'M8 12l-4-4h2.5V3h3v5H12L8 12zM3 13v2h10v-2H3z', 'minimax-download-md-btn', () => downloadHandler(actionBar));
            // 全量导出按钮
            const obAllBtn = createBtn(chrome.i18n.getMessage('saveAllToObsidian') || '导出全量对话到Obsidian', 'M1 2v12h4V2H1zm1 1h2v10H2V3zm1 1v1h1V4H3zm0 2v1h1V6H3zm5-4v12h4V2H8zm1 1h2v10H9V3zm1 1v1h1V4h-1zm0 2v1h1V6h-1z', 'minimax-save-all-btn', saveAllHandler, 'gourd-full-export');
            const dlAllBtn = createBtn(chrome.i18n.getMessage('downloadAllAsMd') || '下载全量对话到markdown', 'M8 10l-4-4h2V1h4v5h2L8 10zM1 11v3h14v-3H1zm1 1h12v1H2v-1z', 'minimax-download-all-btn', downloadAllHandler, 'gourd-full-export');
            const aiBtn = createBtn(chrome.i18n.getMessage('aiOrganize') || 'AI整理', 'M8 1.5 l1.8 4.7 4.7 1.8 -4.7 1.8 -1.8 4.7 -1.8 -4.7 -4.7 -1.8 4.7 -1.8 z', 'minimax-ai-organize-btn', aiOrganizeHandler, 'gourd-ai-organize');
            // 插入到操作区
            copyBtn.insertAdjacentElement('afterend', obAllBtn);
            copyBtn.insertAdjacentElement('afterend', dlAllBtn);
            copyBtn.insertAdjacentElement('afterend', obBtn);
            copyBtn.insertAdjacentElement('afterend', dlBtn);
            copyBtn.insertAdjacentElement('afterend', aiBtn);
            // 为按钮添加可见性控制所需的 class（DeepSeek/Kimi/Doubao/Qianwen/Minimax）
            obBtn.classList.add('gourd-save-obsidian');
            dlBtn.classList.add('gourd-download-md');
            obAllBtn.classList.add('gourd-save-all');
            dlAllBtn.classList.add('gourd-download-all');
        },
        /** 从操作栏向上查找 AI 回复内容区域 */
        getContentNode: (actionBar) => {
            const msgContainer = actionBar.closest('[data-msg-id]');
            if (msgContainer) {
                return msgContainer.querySelector('.matrix-markdown') || msgContainer.querySelector('.message-content');
            }
            return null;
        },
        /** MiniMax 特定 DOM 清理 */
        cleanDOM: (clone) => {
            clone.querySelectorAll('button, svg, .code-copy-icon, .think-container, [class*="tool-call"], [class*="tool-name"]').forEach(n => n.remove());
            // 清理代码块
            clone.querySelectorAll('.code-block-wrapper, .code-block-box').forEach(wrapper => {
                const codeEl = wrapper.querySelector('code');
                if (codeEl) {
                    const lang = Array.from(codeEl.classList).find(c => c.startsWith('language-')) || '';
                    const pre = document.createElement('pre');
                    const code = document.createElement('code');
                    if (lang) code.className = lang;
                    code.textContent = codeEl.textContent;
                    pre.appendChild(code);
                    wrapper.parentNode.replaceChild(pre, wrapper);
                }
            });
        },
        /** 获取对话轮次节点（MiniMax 使用 data-msg-id 标识每条消息） */
        getRoundNodes: () => {
            const allMsgs = document.querySelectorAll('[data-msg-id]');
            const rounds = [];
            let currentUser = null;
            allMsgs.forEach(msg => {
                const isAI = !!msg.querySelector('.matrix-markdown');
                if (isAI) {
                    rounds.push({ userNode: currentUser, aiNode: msg, anchorNode: msg });
                    currentUser = null;
                } else {
                    currentUser = msg;
                }
            });
            return rounds;
        },
        /** 提取用户消息内容 */
        getUserContentNode: (node) => node.querySelector('.message-content .text-pretty') || node.querySelector('.message-content') || node,
        /** 提取 AI 回复的 markdown 内容 */
        getAIContentNode: (node) => node.querySelector('.matrix-markdown') || node.querySelector('.message-content') || node
    }
};

/** 核心逻辑：获取当前平台 */
let currentPlatform = null;
function getCurrentPlatform() {
    if (currentPlatform) return currentPlatform;
    for (const key in PLATFORMS) { if (PLATFORMS[key].match()) { currentPlatform = PLATFORMS[key]; return currentPlatform; } }
    return null;
}

/**
 * 获取当前页面所属平台的 key（与 PLATFORMS 对象的 key 一致）
 * 未匹配任何平台时返回 null
 * @returns {string|null}
 */
function getCurrentPlatformKey() {
    for (const key in PLATFORMS) {
        if (PLATFORMS[key].match()) return key;
    }
    return null;
}

/**
 * 根据 storage 中的 buttonVisibility 计算当前平台的最终按钮配置
 * 兼容旧字段 showRoundButtons / aiOrganizeEnabled
 * @param {Object} settings - 从 storage 读取的完整设置
 * @param {string} platformKey - 当前平台 key
 * @returns {{saveObsidian:boolean, downloadMd:boolean, saveAll:boolean, downloadAll:boolean, aiOrganize:boolean}}
 */
function resolveButtonVisibility(settings, platformKey) {
    const defaults = DEFAULT_SETTINGS.buttonVisibility[platformKey] || DEFAULT_SETTINGS.buttonVisibility.gemini;
    let cfg = { ...defaults };
    const bv = settings && settings.buttonVisibility;
    if (bv && bv[platformKey] && typeof bv[platformKey] === 'object') {
        for (const f of BV_FIELDS) {
            if (typeof bv[platformKey][f] === 'boolean') cfg[f] = bv[platformKey][f];
        }
    } else {
        // 旧配置回退：showRoundButtons 控制 saveAll/downloadAll，aiOrganizeEnabled 控制 aiOrganize
        if (typeof settings?.showRoundButtons === 'boolean') {
            cfg.saveAll = settings.showRoundButtons;
            cfg.downloadAll = settings.showRoundButtons;
        }
        if (typeof settings?.aiOrganizeEnabled === 'boolean') {
            cfg.aiOrganize = settings.aiOrganizeEnabled;
        }
    }
    // 全局“在操作栏显示 AI 整理按钮”作为主开关：关闭时无论平台配置如何，一律隐藏 AI 整理按钮
    if (settings && settings.aiOrganizeEnabled === false) {
        cfg.aiOrganize = false;
    }
    return cfg;
}

/**
 * 获取包含当前操作栏和内容的 AI 消息最外层公共容器（全平台保底防重）
 * @param {HTMLElement} contentEl - 内容节点
 * @param {HTMLElement} actionBar - 操作栏节点
 * @returns {HTMLElement|null} 公共容器节点
 */
function getMessageContainer(contentEl, actionBar) {
    if (contentEl) {
        const msgContainer = contentEl.closest('model-response, [data-message-author-role="model"], [data-message-author-role="assistant"], article, .message, [class*="message-wrap"], .chat-answers-card-wrap, [data-msg-id], .ds-message, .segment-content') || contentEl.parentElement;
        if (msgContainer) return msgContainer;
    }
    return actionBar ? (actionBar.closest('model-response, [data-message-author-role="model"], [data-message-author-role="assistant"], article, .message, [class*="message-wrap"], .chat-answers-card-wrap, [data-msg-id], .ds-message, .segment-content') || actionBar.parentElement || actionBar) : null;
}

/** 核心逻辑：初始化注入按钮 */
function init() {
    const platform = getCurrentPlatform();
    if (!platform) return;
    let isThrottling = false;
    const observer = new MutationObserver((mutations) => {
        if (isThrottling) return;
        // 仅当有元素节点被新增时才触发注入扫描，跳过纯文本/属性/移除类变更，
        // 降低对宿主 SPA 频繁 DOM 更新的放大效应
        let hasAddedElement = false;
        for (const m of mutations) {
            if (m.addedNodes && m.addedNodes.length) {
                for (const n of m.addedNodes) { if (n.nodeType === 1) { hasAddedElement = true; break; } }
            }
            if (hasAddedElement) break;
        }
        if (!hasAddedElement) return;
        isThrottling = true;
        setTimeout(() => {
            isThrottling = false;
            // 注入导出按钮（单条 + 全量）
            platform.getCopyButtons().forEach(copyBtn => {
                const actionBar = platform.getActionBar(copyBtn);
                if (actionBar) {
                    const contentEl = platform.getContentNode(actionBar);
                    const msgContainer = getMessageContainer(contentEl, actionBar);
                    
                    // 全平台防重保底：如果当前消息容器中已存在本项目的任何导出按钮，则跳过
                    if (msgContainer && msgContainer.querySelector('[data-test-id*="-to-obsidian-btn"], [data-test-id*="ai-to-obsidian-btn"]')) {
                        if (contentEl && contentEl.getAttribute('data-gourd-injected') !== 'true') {
                            contentEl.setAttribute('data-gourd-injected', 'true');
                        }
                        return;
                    }

                    if (!platform.hasInjected(actionBar)) {
                        try {
                            platform.inject(
                                copyBtn, actionBar,
                                (ab) => handleAction(ab, 'save'),
                                (ab) => handleAction(ab, 'download'),
                                () => handleExtractAll('save'),
                                () => handleExtractAll('download'),
                                () => handleAIOrganize()
                            );
                            // 标记内容节点以供后备检测
                            if (contentEl) {
                                contentEl.setAttribute('data-gourd-injected', 'true');
                            }
                        } catch (e) {
                            console.error('Calabash Injection Error:', e);
                        }
                    }
                }
            });
            // 应用按平台的按钮可见性设置
            applyButtonVisibility();
        }, 300);
    });
    observer.observe(document.body, { childList: true, subtree: true });

    // 页面加载后立即应用一次按钮可见性设置，确保与 storage 同步
    applyButtonVisibility();
}

/**
 * 监听 chrome.storage.local 变化，在其他标签页修改按钮相关设置后自动应用
 * 避免只能在当前活动标签页生效的问题（含全局 AI 整理主开关）
 */
if (chrome.storage && chrome.storage.onChanged && chrome.storage.onChanged.addListener) {
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        if (changes.buttonVisibility || changes.aiOrganizeEnabled || changes.showRoundButtons) {
            // 任意相关配置变化（含全局开关），重新应用当前页面的按钮可见性
            applyButtonVisibility();
        }
    });
}

/**
 * 防御性守护：监听所有 gourd-* 按钮的 style 属性变化
 * 解决 minimax 等 SPA 框架在重新渲染时覆盖 inline style 导致按钮重新显示的问题
 * 使用 debounce 避免频繁触发
 */
let visibilityGuardTimer = null;
let visibilityGuardObserver = null;
const guardedButtons = new WeakSet();
function startVisibilityGuard() {
    if (visibilityGuardObserver) return;
    try {
        // 共享一个 observer，但只观察扩展自己注入的按钮元素（见 guardButton），
        // 而非整个 document.body，避免对宿主页面所有元素 style 变化产生全局回调开销
        visibilityGuardObserver = new MutationObserver((mutations) => {
            let needsReapply = false;
            for (const m of mutations) {
                if (m.type === 'attributes' && m.attributeName === 'style') { needsReapply = true; break; }
            }
            if (!needsReapply) return;
            // debounce 100ms，避免在 SPA 批量重置中频繁触发
            clearTimeout(visibilityGuardTimer);
            visibilityGuardTimer = setTimeout(() => {
                applyButtonVisibility();
            }, 100);
        });
    } catch (e) {
        console.error('Calabash visibility guard failed:', e);
    }
}

/**
 * 将单个注入按钮纳入可见性守护（仅观察该元素自身的 style 变化）
 * @param {Element} el - 已注入的 gourd 按钮
 */
function guardButton(el) {
    if (!visibilityGuardObserver || !el || guardedButtons.has(el)) return;
    try {
        visibilityGuardObserver.observe(el, { attributes: true, attributeFilter: ['style'] });
        guardedButtons.add(el);
    } catch (e) {
        // 忽略无法观察的节点
    }
}
// 尽早启动守护，覆盖所有 gourd 注入按钮（包括动态创建）
startVisibilityGuard();

/**
 * 根据当前平台的 buttonVisibility 设置控制页面上所有注入按钮的显示/隐藏
 * 作用于页面中所有带 gourd-* class 的按钮（单条、全量、AI整理）
 * 未匹配任何平台时不做任何修改
 */
async function applyButtonVisibility() {
    const platformKey = getCurrentPlatformKey();
    if (!platformKey) return;
    const settings = await getSettings();
    const cfg = resolveButtonVisibility(settings, platformKey);
    // 使用 !important inline style：抵御 minimax 等 SPA 框架重新渲染时重置 style.display
    const setVisible = (el, visible) => {
        if (visible) {
            el.style.removeProperty('display');
        } else {
            el.style.setProperty('display', 'none', 'important');
        }
    };

    // 单条按钮：保存到Obsidian / 下载为Markdown
    document.querySelectorAll('.gourd-save-obsidian').forEach(el => {
        setVisible(el, cfg.saveObsidian); guardButton(el);
    });
    document.querySelectorAll('.gourd-download-md').forEach(el => {
        setVisible(el, cfg.downloadMd); guardButton(el);
    });
    // 全量导出按钮：保存全量 / 下载全量
    document.querySelectorAll('.gourd-save-all').forEach(el => {
        setVisible(el, cfg.saveAll); guardButton(el);
    });
    document.querySelectorAll('.gourd-download-all').forEach(el => {
        setVisible(el, cfg.downloadAll); guardButton(el);
    });
    // AI 整理按钮
    document.querySelectorAll('.gourd-ai-organize').forEach(el => {
        setVisible(el, cfg.aiOrganize); guardButton(el);
    });
}

/* injectRoundButtons 和 handleRoundExport 已移除：
   全量导出按钮直接注入到每条 AI 回复的操作栏中（与单条导出按钮并列），
   不再使用独立的 per-round 按钮条 */

/** 核心处理：单条对话动作 */
async function handleAction(actionBar, type) {
    const platform = getCurrentPlatform();
    const contentEl = platform.getContentNode(actionBar);
    if (!contentEl) { console.error(chrome.i18n.getMessage('contentNodeError')); return; }
    
    const clone = contentEl.cloneNode(true);
    platform.cleanDOM(clone);
    let md = turndownService.turndown(clone.innerHTML);
    
    // 1. 确保代码块起始符前有空行，并移除起始符前的所有缩进空格
    md = md.replace(/([^\n])(\s*\`\`\`)/g, '$1\n\n$2');
    md = md.replace(/^\s+(\`\`\`)/gm, '$1'); // 强制移除行首 ``` 前的空格
    
    // 2. 确保代码块结束符前面没有缩进，且后面有空行
    const codeBlockEndFix = new RegExp('\\n\\s+(```)\\n', 'g');
    md = md.replace(codeBlockEndFix, '\n$1\n\n');
    
    // Frontmatter 注入（通用元数据，与文件名/路径无关）
    const settings = await getSettings();
    md = applyFrontmatter(md, settings);
    const preFile = await generateFileName(settings);

    if (type === 'save') await performSave(md, preFile);
    else await performDownload(md, preFile);
}

/** 核心处理：全量提取动作 */
async function handleExtractAll(actionType) {
    if (isExtracting) return;
    isExtracting = true;
    isExtractingCancelled = false;
    const platform = getCurrentPlatform();
    if (!platform) { isExtracting = false; return; }

    let overlayTakenOver = false;
    try {
        showExtractionProgress(actionType);
        const settings = await getSettings();
        // 未授权 Vault 文件夹时给出一次性授权引导（不打断当前保存）
        if (!settings.vaultFolderName) {
            showProgressHint(chrome.i18n.getMessage('authHintUnauthorized') || '提示：授权 Vault 文件夹后，长对话可自动保存，无需弹窗');
        }

        // 1. 自动滚动加载历史（各平台滚动容器选择器）
        const scrollContainer = document.querySelector('main [role="log"]') || document.querySelector('[class*="chat-scroll-container"]') || document.querySelector('.ds-scroll-area-content') || document.querySelector('[class*="v_list_scroller"]') || document.querySelector('[class*="scroll-container"]') || document.querySelector('[class*="chat-list"]') || document.querySelector('.flow-scrollbar') || window;
        let lastH = 0, noChange = 0;
        for (let i = 0; i < 30; i++) {
            if (isExtractingCancelled) { chrome.runtime.sendMessage({ action: 'EXTRACT_ABORTED' }); return; }
            // 加载阶段占 0-70%：总加载量未知，按迭代次数渐近推进，并展示真实的已加载轮次
            const loadedRounds = platform.getRoundNodes ? platform.getRoundNodes().length : 0;
            const loadProgress = Math.round(70 * (1 - Math.pow(0.82, i + 1)));
            chrome.runtime.sendMessage({ action: 'EXTRACT_PROGRESS', progress: `${loadProgress}%` });
            updateExtractionProgress(loadProgress, loadedRounds > 0 ? (chrome.i18n.getMessage('statusLoadingRounds', [String(loadedRounds)]) || `已加载 ${loadedRounds} 段历史对话...`) : undefined);

            if (scrollContainer === window) window.scrollTo(0, 0); else scrollContainer.scrollTop = 0;
            await new Promise(r => setTimeout(r, 1500));
            
            if (isExtractingCancelled) { chrome.runtime.sendMessage({ action: 'EXTRACT_ABORTED' }); return; }
            const curH = scrollContainer === window ? document.documentElement.scrollHeight : scrollContainer.scrollHeight;
            if (curH === lastH) { if (++noChange >= 3) break; } else { noChange = 0; lastH = curH; }
        }
        
        if (isExtractingCancelled) { chrome.runtime.sendMessage({ action: 'EXTRACT_ABORTED' }); return; }
        chrome.runtime.sendMessage({ action: 'EXTRACT_PROGRESS', progress: '70%' });
        updateExtractionProgress(70, chrome.i18n.getMessage('statusProcessing') || '正在解析对话内容...');

        // 2. 提取对话节点
        const selectors = { 'Gemini': 'user-query, model-response, [data-message-author-role="user"], [data-message-author-role="model"], [data-message-author-role="assistant"], article[data-author]', 'DeepSeek': '.ds-message', 'Kimi': '.segment-content', 'Doubao': '.v_list_row', 'Qianwen': '[class*="message-select-wrapper-question"], [class*="message-select-wrapper-answer"]', 'Minimax': '[data-msg-id]' };
        const selector = selectors[platform.name] || '.ds-markdown, .markdown, [id*="model-response-message-content"]';
        let nodes;
        if (platform.name === 'Doubao') {
            // 豆包为虚拟列表：自顶向下滚动，边滚边按内容签名去重收集节点克隆，避免只拿到当前视口内的消息
            const sc = (scrollContainer === window) ? document.scrollingElement : scrollContainer;
            const seen = new Map();
            const sig = el => (el.innerText || '').trim().slice(0, 120) + '|' + (el.innerText || '').trim().length;
            if (scrollContainer === window) window.scrollTo(0, 0); else sc.scrollTop = 0;
            await new Promise(r => setTimeout(r, 600));
            let prevTop = -1;
            for (let g = 0; g < 300 && !isExtractingCancelled; g++) {
                document.querySelectorAll(selector).forEach(el => { const t = (el.innerText || '').trim(); if (!t) return; const k = sig(el); if (!seen.has(k)) seen.set(k, el.cloneNode(true)); });
                const top = sc.scrollTop;
                if (top === prevTop && g > 0) break;
                prevTop = top;
                sc.scrollTop = top + Math.max(300, Math.floor(sc.clientHeight * 0.8));
                await new Promise(r => setTimeout(r, 350));
            }
            nodes = Array.from(seen.values());
        } else {
            nodes = Array.from(document.querySelectorAll(selector));
        }
        if (nodes.length === 0) nodes = Array.from(document.querySelectorAll('.ds-markdown, .markdown, [id*="model-response-message-content"]'));
        
        if (nodes.length === 0) { 
            chrome.runtime.sendMessage({ action: 'EXTRACT_ERROR', errorKey: 'noChatFound' }); 
            hideExtractionProgress();
            return; 
        }

        if (isExtractingCancelled) { chrome.runtime.sendMessage({ action: 'EXTRACT_ABORTED' }); return; }

        // 3. 转换并合并（解析阶段进度占 70-90%）
        let fullMd = '', round = 0;
        const totalNodes = nodes.length;
        for (let idx = 0; idx < totalNodes; idx++) {
            const node = nodes[idx];
            // 解析进度：每处理若干节点更新一次，并周期性让出主线程，避免长对话解析时界面卡顿
            if (idx % 3 === 0 || idx === totalNodes - 1) {
                const parseProgress = 70 + Math.round(20 * ((idx + 1) / totalNodes));
                updateExtractionProgress(parseProgress, chrome.i18n.getMessage('statusParsing', [`${idx + 1}/${totalNodes}`]) || `正在整理对话内容 ${idx + 1}/${totalNodes}...`);
                await new Promise(r => setTimeout(r, 0));
            }
            if (isExtractingCancelled) { chrome.runtime.sendMessage({ action: 'EXTRACT_ABORTED' }); return; }
            // 按优先级逐个尝试正文选择器（而非靠文档顺序），确保 DeepSeek 答案优先于思考块、Kimi 取到全部 markdown 块
            const contentSelectors = ['.ds-assistant-message-main-content', '.qk-markdown', '.chat-question-wrap', '.md-box-root', '.segment-content-box', '.matrix-markdown', '.markdown-container', '.flow-markdown-body', '.tongyi-markdown', '.ds-markdown', '[id*="model-response-message-content"]', 'message-content', 'response-element', '.markdown', '.user-query-content', '.user-content', '[data-testid="message_text_content"]', '.message-content'];
            let contentNode = null;
            for (const cs of contentSelectors) { contentNode = node.querySelector(cs); if (contentNode) break; }
            if (!contentNode) contentNode = node;
            const isUser = node.tagName.toLowerCase() === 'user-query' || node.getAttribute('data-message-author-role') === 'user' || node.getAttribute('data-author') === 'user' || (platform.name === 'DeepSeek' && node.classList.contains('ds-message') && !node.querySelector('.ds-markdown')) || node.querySelector('.user-content') !== null || node.querySelector('[data-testid="send_message"]') !== null || node.querySelector('.message.sent') !== null || (node.matches('[class*="bubble"]') && !node.classList.contains('tongyi-markdown')) || node.closest('[class*="user"], [class*="human"], [data-testid*="user"]') !== null || node.querySelector('[class*="user"], [data-testid*="user"]') !== null || node.querySelector('[class*="send-msg"]') !== null || node.querySelector('.chat-question-wrap') !== null;
            
            const clone = contentNode.cloneNode(true);
            if (isUser && platform.name === 'Gemini') { clone.querySelectorAll('.aria-label-only, .v-aria-label, [aria-label*="你说"], [aria-label*="You said"]').forEach(el => el.remove()); }
            platform.cleanDOM(clone);
            
            let md = turndownService.turndown(clone.innerHTML);
            if (!md?.trim()) continue;

            // 提取时间戳（仅针对 Gemini 平台）
            let timeStr = '';
            if (isUser && platform.name === 'Gemini') {
                const timeMatch = md.match(/(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})/);
                if (timeMatch) {
                    timeStr = `${timeMatch[1]}\n\n`;
                    // 移除时间戳，并清理前后的空行
                    md = md.replace(/\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}/, '');
                }
                // 彻底清理"你说"和多余空行
                md = md.replace(/\n*(你说|You said)\n*/g, '\n').trim();
            }

            // 1. 确保代码块起始符前有空行，并移除起始符前的所有缩进空格
            md = md.replace(/([^\n])(\s*\`\`\`)/g, '$1\n\n$2');
            md = md.replace(/^\s+(\`\`\`)/gm, '$1'); 

            let h1 = ''; if (isUser) { round++; h1 = `# 第 ${round} 轮对话\n\n`; }
            const h2 = isUser ? `## 我\n\n` : `## ${platform.name}\n\n`;
            fullMd += `${h1}${timeStr}${h2}${md}\n\n---\n\n`;
        }

        // 4. 执行结果
        if (isExtractingCancelled) { chrome.runtime.sendMessage({ action: 'EXTRACT_ABORTED' }); return; }

        // AI 整理模式：对原始全量对话进行 AI 摘要/关键点提炼，拼装后进入可编辑预览面板
        // runAIOrganize 自行接管进度浮窗与 isExtracting 生命周期
        if (actionType === 'ai') {
            overlayTakenOver = true;
            await runAIOrganize(fullMd, settings);
            return;
        }

        // Frontmatter 注入（通用元数据；文件名统一由 generateFileName 生成）
        fullMd = applyFrontmatter(fullMd, settings);
        const preFile = await generateFileName(settings);
        
        updateExtractionProgress(90, chrome.i18n.getMessage('statusExtractComplete') || '提取完成，正在保存...');

        if (actionType === 'download') {
            await performDownload(fullMd, preFile);
            chrome.runtime.sendMessage({ action: 'EXTRACT_FINISHED' });
            updateExtractionProgress(100, chrome.i18n.getMessage('statusDownloadedTo', [`${preFile}.md`]) || `✓ 已下载：${preFile}.md`);
            setTimeout(hideExtractionProgress, 2000);
        } else {
            // 全量保存：延迟唤起 Obsidian，先让进度条走满 100% 再打开，避免“进度未完成但文件已保存”的错觉
            const result = await performSave(fullMd, preFile, undefined, { deferOpen: true });
            overlayTakenOver = result.overlayTakenOver;
            if (overlayTakenOver) {
                // 浮窗已被“等待授权”面板接管，不做任何隐藏操作
                // isExtracting 将在 overlay 的退出路径中重置
                return;
            } else {
                // 已完成写入：先展示 100%，短暂延迟后再在页面内唤起 Obsidian（不跳转标签页）
                chrome.runtime.sendMessage({ action: 'EXTRACT_FINISHED' });
                updateExtractionProgress(100, chrome.i18n.getMessage('statusSavedTo', [preFile]) || `✓ 已保存到 Obsidian：${preFile}`);
                if (result.obsidianUrl) {
                    pendingOpenTimer = setTimeout(() => {
                        pendingOpenTimer = null;
                        openObsidianViaAnchor(result.obsidianUrl);
                        setTimeout(hideExtractionProgress, 1200);
                    }, 250);
                } else {
                    setTimeout(hideExtractionProgress, 2000);
                }
            }
        }
    } catch (err) {
        chrome.runtime.sendMessage({ action: 'EXTRACT_ERROR', errorKey: 'saveFailed', errorMsg: err && err.message ? String(err.message) : '' });
        hideExtractionProgress();
    } finally {
        // overlay 接管时不重置锁，由 overlay 的退出路径（取消/下载/EXTRACT_FINISHED）负责重置
        if (!overlayTakenOver) {
            isExtracting = false;
        }
    }
}

// ========== AI 整理功能（浏览器内置 Prompt API / LanguageModel） ==========

/** AI 整理入口：复用全量提取流程（actionType='ai'），提取完成后进入 AI 处理与预览 */
function handleAIOrganize() {
    return handleExtractAll('ai');
}

/**
 * 检测浏览器内置 AI（Prompt API）可用性
 * @returns {Promise<'unsupported'|'unavailable'|'downloadable'|'downloading'|'available'>}
 */
async function checkAIAvailability() {
    try {
        if (typeof LanguageModel === 'undefined' || !LanguageModel || typeof LanguageModel.availability !== 'function') {
            return 'unsupported';
        }
        const status = await LanguageModel.availability();
        return status || 'unavailable';
    } catch (e) {
        console.warn('Calabash: 内置 AI 可用性检测失败', e);
        return 'unsupported';
    }
}

/**
 * 将全量对话 Markdown 按轮次/段落切分为不超过预算的块，规避内置模型上下文窗口限制
 * @param {string} md - 原始 Markdown
 * @param {number} budget - 每块最大字符数
 * @returns {string[]} 分块数组
 */
function splitMarkdownIntoChunks(md, budget) {
    if (!md) return [];
    if (md.length <= budget) return [md];
    const segments = md.split(/\n---\n/);
    const chunks = [];
    let buf = '';
    const flush = () => { if (buf.trim()) chunks.push(buf.trim()); buf = ''; };
    for (const seg of segments) {
        const piece = seg.trim();
        if (!piece) continue;
        if (piece.length > budget) {
            flush();
            const paras = piece.split(/\n\n+/);
            let sub = '';
            for (const p of paras) {
                if (sub && (sub.length + p.length + 2) > budget) { chunks.push(sub); sub = ''; }
                if (p.length > budget) {
                    if (sub) { chunks.push(sub); sub = ''; }
                    for (let i = 0; i < p.length; i += budget) chunks.push(p.slice(i, i + budget));
                } else {
                    sub += (sub ? '\n\n' : '') + p;
                }
            }
            if (sub) chunks.push(sub);
        } else if (buf && (buf.length + piece.length + 8) > budget) {
            flush();
            buf = piece;
        } else {
            buf += (buf ? '\n\n---\n\n' : '') + piece;
        }
    }
    flush();
    return chunks.length ? chunks : [md];
}

/** 构造单块整理提示词（内容较短时一次成型） */
function buildSinglePrompt(fullMd) {
    const sh = chrome.i18n.getMessage('aiSummaryHeading') || '摘要';
    const kh = chrome.i18n.getMessage('aiKeyPointsHeading') || '关键点';
    return `你是一名专业的知识整理助手。请阅读以下完整的 AI 对话，用与对话相同的语言进行整理，严格按如下 Markdown 结构输出：\n\n## ${sh}\n（用 2-4 句话概括整段对话的核心内容）\n\n## ${kh}\n- （提炼对话中的关键信息，按重要性排序，控制在 10 条以内）\n\n只输出上述两个部分，不要添加其它标题、前后缀或客套话，不要编造对话中不存在的信息。\n\n完整对话：\n"""\n${fullMd}\n"""`;
}

/** 构造分块要点提炼提示词（map 阶段） */
function buildMapPrompt(chunk) {
    return `你是一名专业的对话分析助手。请阅读以下 AI 对话片段，用与对话相同的语言提炼其中的关键信息点，输出为简洁的 Markdown 无序列表（每行以 "- " 开头）。只输出要点列表，不要添加标题或解释，不要编造不存在的信息。\n\n对话片段：\n"""\n${chunk}\n"""`;
}

/** 构造要点汇总提示词（reduce 阶段） */
function buildReducePrompt(pointsText) {
    const sh = chrome.i18n.getMessage('aiSummaryHeading') || '摘要';
    const kh = chrome.i18n.getMessage('aiKeyPointsHeading') || '关键点';
    return `你是一名专业的知识整理助手。以下是从一段 AI 对话中分批提炼出的要点。请整合、去重、归纳，用与要点相同的语言，严格按如下 Markdown 结构输出：\n\n## ${sh}\n（用 2-4 句话概括整段对话的核心内容）\n\n## ${kh}\n- （合并同类项后的关键信息，按重要性排序，控制在 10 条以内）\n\n只输出上述两个部分，不要添加其它标题或说明，不要编造不存在的信息。\n\n待整合的要点：\n"""\n${pointsText}\n"""`;
}

/**
 * 调用内置模型，在超出上下文配额时自动缩减输入重试
 * @param {Object} session - LanguageModel 会话
 * @param {string} prompt - 提示词
 * @param {AbortSignal} signal - 中断信号
 * @param {number} [depth] - 递归深度保护
 * @returns {Promise<string>}
 */
async function promptWithRetry(session, prompt, signal, depth = 0) {
    try {
        return await session.prompt(prompt, { signal });
    } catch (e) {
        const isQuota = e && (e.name === 'QuotaExceededError' || /quota|too large|input is too large/i.test(e.message || ''));
        if (isQuota && depth < 3 && prompt.length > 800) {
            const truncated = prompt.slice(0, Math.floor(prompt.length * 0.6));
            return await promptWithRetry(session, truncated, signal, depth + 1);
        }
        throw e;
    }
}

/**
 * AI 整理主流程：可用性检测 -> 创建会话（含模型下载进度）-> map-reduce 生成摘要与关键点 -> 拼装 -> 预览面板
 * 接管进度浮窗与 isExtracting 生命周期，内部已捕获异常不会向外抛出
 * @param {string} rawFullMd - 未注入 Frontmatter 的原始全量对话 Markdown
 * @param {Object} settings - 插件设置
 */
async function runAIOrganize(rawFullMd, settings) {
    const status = await checkAIAvailability();
    if (status === 'unsupported' || status === 'unavailable') {
        showAIUnavailableOverlay(rawFullMd, settings);
        return;
    }

    const controller = new AbortController();
    if (progressOverlayEl) {
        const cancelBtn = progressOverlayEl.querySelector('.gourd-progress-cancel-btn');
        if (cancelBtn) cancelBtn.addEventListener('click', () => { try { controller.abort(); } catch (_) {} });
    }

    let session = null;
    try {
        updateExtractionProgress(90, chrome.i18n.getMessage('aiProcessing') || 'AI 正在整理对话...');

        session = await LanguageModel.create({
            signal: controller.signal,
            monitor(m) {
                m.addEventListener('downloadprogress', (e) => {
                    const pct = Math.round((e.loaded || 0) * 100);
                    updateExtractionProgress(pct, chrome.i18n.getMessage('aiDownloadingModel', [`${pct}%`]) || `正在下载 AI 模型 ${pct}%...`);
                });
            }
        });

        if (isExtractingCancelled) { isExtracting = false; hideExtractionProgress(); return; }

        const CHUNK_BUDGET = 3000;
        const chunks = splitMarkdownIntoChunks(rawFullMd, CHUNK_BUDGET);
        let organized = '';

        if (chunks.length <= 1) {
            updateExtractionProgress(95, chrome.i18n.getMessage('aiSummarizing', ['1', '1']) || '正在整理 1/1...');
            organized = await promptWithRetry(session, buildSinglePrompt(chunks[0] || rawFullMd), controller.signal);
        } else {
            const partials = [];
            for (let i = 0; i < chunks.length; i++) {
                if (isExtractingCancelled) { isExtracting = false; hideExtractionProgress(); return; }
                updateExtractionProgress(90 + Math.round(8 * ((i + 1) / chunks.length)), chrome.i18n.getMessage('aiSummarizing', [String(i + 1), String(chunks.length)]) || `正在整理 ${i + 1}/${chunks.length}...`);
                const part = await promptWithRetry(session, buildMapPrompt(chunks[i]), controller.signal);
                if (part && part.trim()) partials.push(part.trim());
            }
            updateExtractionProgress(99, chrome.i18n.getMessage('aiSummarizing', [String(chunks.length), String(chunks.length)]) || '正在汇总...');
            organized = await promptWithRetry(session, buildReducePrompt(partials.join('\n')), controller.signal);
        }

        try { session.destroy(); } catch (_) {}
        session = null;

        if (isExtractingCancelled) { isExtracting = false; hideExtractionProgress(); return; }
        if (!organized || !organized.trim()) throw new Error('empty AI result');

        const originalHeading = chrome.i18n.getMessage('aiOriginalHeading') || '完整对话';
        let finalMd = `${organized.trim()}\n\n---\n\n# ${originalHeading}\n\n${rawFullMd}`;
        finalMd = applyFrontmatter(finalMd, settings);
        const preFile = await generateFileName(settings);

        showAIResultOverlay(finalMd, preFile, settings);
    } catch (err) {
        try { if (session) session.destroy(); } catch (_) {}
        if ((controller.signal && controller.signal.aborted) || isExtractingCancelled || (err && err.name === 'AbortError')) {
            isExtracting = false;
            return;
        }
        console.error('Calabash AI 整理失败:', err);
        showAIErrorOverlay(rawFullMd, settings, (err && err.message) ? String(err.message) : '');
    }
}

/**
 * 将（非 AI 的）原始全量对话按普通流程导出，供 AI 不可用/失败时降级使用
 * @param {string} rawFullMd - 原始全量对话 Markdown
 * @param {Object} settings - 插件设置
 * @param {'save'|'download'} type - 导出方式
 */
async function aiFallbackExport(rawFullMd, settings, type) {
    const md = applyFrontmatter(rawFullMd, settings);
    const preFile = await generateFileName(settings);
    if (type === 'download') {
        await performDownload(md, preFile);
        isExtracting = false;
        hideExtractionProgress();
    } else {
        const result = await performSave(md, preFile);
        if (result && result.overlayTakenOver) return;
        isExtracting = false;
        hideExtractionProgress();
    }
}

/** AI 面板头部星形图标 */
function aiOverlayIconHTML(color) {
    return `<svg viewBox="0 0 24 24" width="40" height="40" fill="${color || '#a78bfa'}" style="filter: drop-shadow(0 0 8px rgba(167,139,250,0.4)) !important; display: block !important; margin: 0 auto !important;"><path d="M12 2l2.4 6.4L21 11l-6.6 2.6L12 20l-2.4-6.4L3 11l6.6-2.6z"></path></svg>`;
}

/**
 * AI 整理完成后的可编辑预览面板：保存到 Obsidian / 下载 / 复制 / 取消
 * @param {string} md - 拼装后的完整 Markdown
 * @param {string} preFile - 预生成文件名（不含 .md）
 * @param {Object} settings - 插件设置
 */
function showAIResultOverlay(md, preFile, settings) {
    if (!progressOverlayEl) {
        progressOverlayEl = document.createElement('div');
        progressOverlayEl.className = 'gourd-progress-overlay';
        const c = document.createElement('div');
        c.className = 'gourd-progress-card';
        progressOverlayEl.appendChild(c);
        document.body.appendChild(progressOverlayEl);
    }
    const card = progressOverlayEl.querySelector('.gourd-progress-card');
    if (!card) return;
    card.classList.add('gourd-wide');
    card.style.maxHeight = '88vh';
    card.style.overflowY = 'auto';
    card.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'gourd-progress-header';
    const iconContainer = document.createElement('div');
    iconContainer.className = 'gourd-auth-icon-container';
    iconContainer.innerHTML = aiOverlayIconHTML('#a78bfa');
    header.appendChild(iconContainer);

    const title = document.createElement('div');
    title.className = 'gourd-progress-percent';
    title.style.cssText = 'font-size: 20px !important; margin-top: 8px !important;';
    title.textContent = chrome.i18n.getMessage('aiResultReady') || 'AI 整理完成';
    header.appendChild(title);

    const desc = document.createElement('div');
    desc.className = 'gourd-progress-text';
    desc.style.cssText = 'max-width: 460px !important; line-height: 1.6 !important; margin-top: 4px !important;';
    desc.textContent = chrome.i18n.getMessage('aiPreviewHint') || '可编辑下方内容，然后选择保存或下载。';
    header.appendChild(desc);
    card.appendChild(header);

    const textarea = document.createElement('textarea');
    textarea.className = 'gourd-ai-result-textarea';
    textarea.value = md;
    textarea.spellcheck = false;
    card.appendChild(textarea);

    const btnGroup = document.createElement('div');
    btnGroup.className = 'gourd-btn-group';

    const saveBtn = document.createElement('button');
    saveBtn.className = 'gourd-btn-primary';
    saveBtn.textContent = chrome.i18n.getMessage('saveToObsidian') || '保存到 Obsidian';
    saveBtn.onclick = async (e) => {
        e.preventDefault(); e.stopPropagation();
        saveBtn.disabled = true;
        try {
            const result = await performSave(textarea.value, preFile);
            if (result && result.overlayTakenOver) return;
            title.textContent = chrome.i18n.getMessage('saveSuccess') || '✓ 已保存';
            btnGroup.style.display = 'none';
            isExtracting = false;
            setTimeout(hideExtractionProgress, 1200);
        } catch (err) {
            saveBtn.disabled = false;
        }
    };
    btnGroup.appendChild(saveBtn);

    const dlBtn = document.createElement('button');
    dlBtn.className = 'gourd-btn-secondary';
    dlBtn.textContent = chrome.i18n.getMessage('downloadAsMd') || '下载 Markdown';
    dlBtn.onclick = async (e) => {
        e.preventDefault(); e.stopPropagation();
        await performDownload(textarea.value, preFile);
        title.textContent = chrome.i18n.getMessage('saveSuccess') || '✓ 已开始下载';
        btnGroup.style.display = 'none';
        isExtracting = false;
        setTimeout(hideExtractionProgress, 1200);
    };
    btnGroup.appendChild(dlBtn);

    const copyBtn = document.createElement('button');
    copyBtn.className = 'gourd-btn-gray';
    const copyLabel = chrome.i18n.getMessage('copyToClipboard') || '复制';
    copyBtn.textContent = copyLabel;
    copyBtn.onclick = (e) => {
        e.preventDefault(); e.stopPropagation();
        const done = () => { copyBtn.textContent = '✓ ' + copyLabel; setTimeout(() => { copyBtn.textContent = copyLabel; }, 1500); };
        try {
            navigator.clipboard.writeText(textarea.value).then(done).catch(() => { textarea.select(); document.execCommand('copy'); done(); });
        } catch (_) {
            textarea.select(); document.execCommand('copy'); done();
        }
    };
    btnGroup.appendChild(copyBtn);

    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'gourd-btn-gray';
    cancelBtn.textContent = chrome.i18n.getMessage('cancel') || '取消';
    cancelBtn.onclick = (e) => {
        e.preventDefault(); e.stopPropagation();
        isExtracting = false;
        hideExtractionProgress();
    };
    btnGroup.appendChild(cancelBtn);

    card.appendChild(btnGroup);
}

/**
 * AI 不可用降级面板（内置 AI 不支持/不可用时）：引导改用普通导出
 * @param {string} rawFullMd - 原始全量对话 Markdown
 * @param {Object} settings - 插件设置
 */
function showAIUnavailableOverlay(rawFullMd, settings) {
    showAIFallbackOverlay(
        chrome.i18n.getMessage('aiUnavailable') || '内置 AI 不可用',
        chrome.i18n.getMessage('aiUnavailableDesc') || '当前浏览器未启用内置 AI 模型。您可以改用普通导出。',
        rawFullMd, settings
    );
}

/**
 * AI 整理失败降级面板：显示错误信息并引导改用普通导出
 * @param {string} rawFullMd - 原始全量对话 Markdown
 * @param {Object} settings - 插件设置
 * @param {string} [errMsg] - 错误信息
 */
function showAIErrorOverlay(rawFullMd, settings, errMsg) {
    showAIFallbackOverlay(
        chrome.i18n.getMessage('aiError') || 'AI 整理失败',
        errMsg || (chrome.i18n.getMessage('aiError') || 'AI 整理失败'),
        rawFullMd, settings
    );
}

/**
 * AI 不可用 / 失败时的降级面板：改用普通导出（保存/下载）或取消
 * @param {string} titleText - 面板标题
 * @param {string} descText - 说明文案
 * @param {string} rawFullMd - 原始全量对话 Markdown
 * @param {Object} settings - 插件设置
 */
function showAIFallbackOverlay(titleText, descText, rawFullMd, settings) {
    if (!progressOverlayEl) {
        progressOverlayEl = document.createElement('div');
        progressOverlayEl.className = 'gourd-progress-overlay';
        const c = document.createElement('div');
        c.className = 'gourd-progress-card';
        progressOverlayEl.appendChild(c);
        document.body.appendChild(progressOverlayEl);
    }
    const card = progressOverlayEl.querySelector('.gourd-progress-card');
    if (!card) return;
    card.classList.remove('gourd-wide');
    card.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'gourd-progress-header';
    const iconContainer = document.createElement('div');
    iconContainer.className = 'gourd-auth-icon-container';
    iconContainer.innerHTML = aiOverlayIconHTML('#f59e0b');
    header.appendChild(iconContainer);

    const title = document.createElement('div');
    title.className = 'gourd-progress-percent';
    title.style.cssText = 'font-size: 20px !important; margin-top: 8px !important;';
    title.textContent = titleText;
    header.appendChild(title);

    const desc = document.createElement('div');
    desc.className = 'gourd-progress-text';
    desc.style.cssText = 'max-width: 320px !important; line-height: 1.6 !important; margin-top: 4px !important;';
    desc.textContent = descText;
    header.appendChild(desc);
    card.appendChild(header);

    const btnGroup = document.createElement('div');
    btnGroup.className = 'gourd-btn-group';

    const saveBtn = document.createElement('button');
    saveBtn.className = 'gourd-btn-primary';
    saveBtn.textContent = chrome.i18n.getMessage('saveToObsidian') || '保存到 Obsidian';
    saveBtn.onclick = (e) => { e.preventDefault(); e.stopPropagation(); saveBtn.disabled = true; aiFallbackExport(rawFullMd, settings, 'save'); };
    btnGroup.appendChild(saveBtn);

    const dlBtn = document.createElement('button');
    dlBtn.className = 'gourd-btn-secondary';
    dlBtn.textContent = chrome.i18n.getMessage('downloadAsMd') || '下载 Markdown';
    dlBtn.onclick = (e) => { e.preventDefault(); e.stopPropagation(); aiFallbackExport(rawFullMd, settings, 'download'); };
    btnGroup.appendChild(dlBtn);

    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'gourd-btn-gray';
    cancelBtn.textContent = chrome.i18n.getMessage('cancel') || '取消';
    cancelBtn.onclick = (e) => { e.preventDefault(); e.stopPropagation(); isExtracting = false; hideExtractionProgress(); };
    btnGroup.appendChild(cancelBtn);

    card.appendChild(btnGroup);
}

/** 辅助功能：生成文件名 */
async function generateFileName(settings) {
    const now = new Date(), pad = (n) => String(n).padStart(2, '0');
    const platform = getCurrentPlatform();
    const platformName = platform ? platform.name : 'AI';
    const rawTitle = platform?.getChatTitle() || '';
    const chatTitle = rawTitle ? rawTitle.replace(/[\\/:*?"<>|]/g, '_') : platformName;
    const vars = { YYYY: String(now.getFullYear()), MM: pad(now.getMonth() + 1), DD: pad(now.getDate()), HH: pad(now.getHours()), mm: pad(now.getMinutes()), ss: pad(now.getSeconds()), source: platformName, title: chatTitle };
    
    if (settings.fileNameMode === 'template') return (settings.fileNameTemplate || DEFAULT_SETTINGS.fileNameTemplate).replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? `{${k}}`);
    
    let ts = '';
    switch(settings.timestampFormat) { case '14': ts = `${vars.YYYY}${vars.MM}${vars.DD}${vars.HH}${vars.mm}${vars.ss}`; break; case '12': ts = `${vars.YYYY}${vars.MM}${vars.DD}${vars.HH}${vars.mm}`; break; case '8': ts = `${vars.YYYY}${vars.MM}${vars.DD}`; break; }
    
    let src = '';
    if (settings.sourceMode === 'custom' && settings.customSource) src = settings.customSource.replace(/\{title\}/g, chatTitle);
    else if (settings.sourceMode === 'title') src = chatTitle;
    else src = `${platformName}${chrome.i18n.getMessage('chatLog')}`;

    const sep = settings.separator ?? '-';
    if (ts && src) return `${ts}${sep}${src}`;
    return ts || src || chrome.i18n.getMessage('unnamed');
}

// ========== 笔记 Frontmatter（元数据）功能 ==========

/**
 * 为 Markdown 内容添加 YAML Frontmatter 头
 * @param {string} content - 原始 Markdown 内容
 * @param {Object} options - 配置选项
 * @param {string} [options.author] - 作者名（为空则省略该行）
 * @param {string} options.type - 笔记类型
 * @param {string[]} options.tags - 标签数组
 * @returns {string} 带 Frontmatter 的完整 Markdown
 */
function addFrontmatter(content, options) {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const dateStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

    let tagsStr;
    if (!options.tags || options.tags.length === 0) {
        tagsStr = 'tags: []';
    } else {
        tagsStr = 'tags:\n' + options.tags.map(t => `  - ${t}`).join('\n');
    }

    // 作者为空则省略 author 行，保持 Frontmatter 干净
    const authorLine = (options.author && options.author.trim()) ? `author: ${options.author.trim()}\n` : '';
    const frontmatter = `---\n${authorLine}created_at: ${dateStr}\nupdated_at: ${dateStr}\ntype: ${options.type}\n${tagsStr}\n---\n\n`;
    return frontmatter + content;
}

/**
 * 将标签模板字符串解析为标签数组：按逗号/换行分割、trim、过滤空，并把 {platform} 替换为平台名
 * @param {string} template - 用户配置的标签模板（如 "工具/{platform}, 灵感"）
 * @param {string} platformName - 当前平台名
 * @returns {string[]} 标签数组
 */
function parseFrontmatterTags(template, platformName) {
    if (!template) return [];
    return template
        .split(/[,\n]/)
        .map(t => t.trim().replace(/\{platform\}/g, platformName))
        .filter(t => t.length > 0);
}

/**
 * 调度函数：若启用 Frontmatter，则为 Markdown 添加通用元数据头
 * @param {string} md - 原始 Markdown 内容
 * @param {Object} settings - 插件设置对象
 * @returns {string} 处理后的 Markdown（未启用时原样返回）
 */
function applyFrontmatter(md, settings) {
    if (!settings.frontmatterEnabled) return md;
    const platform = getCurrentPlatform();
    const platformName = platform ? platform.name : 'AI';
    const tags = parseFrontmatterTags(settings.frontmatterTags, platformName);
    const type = settings.frontmatterType || 'note';
    return addFrontmatter(md, { author: settings.frontmatterAuthor || '', type, tags });
}

/**
 * 辅助功能：执行保存到 Obsidian
 * 短内容策略：优先通过 FSSA 直写 Vault（支持子目录），失败时降级为 obsidian://new（仅文件名，不含相对路径）。
 * 长内容降级：暂存至 session storage，通过 popup 引导用户授权或下载。
 * @param {string} content - Markdown 笔记内容
 * @param {string} [preFile] - 指定的文件名（若不传则由配置规则自动生成）
 * @param {string} [preVault] - 指定的 Obsidian 库名（若不传则默认从配置获取）
 */
async function performSave(content, preFile, preVault, options = {}) {
    const settings = await getSettings();
    const deferOpen = !!options.deferOpen;
    const vault = preVault || settings.vaultName || 'Obsidian';
    const fileName = preFile || await generateFileName(settings);
    
    const encoded = encodeURIComponent(content);

    if (encoded.length < OBSIDIAN_URL_MAX_ENCODED) {
        // 短内容：优先尝试 FSSA 直写（支持子目录路径）
        if (settings.vaultFolderName) {
            try {
                const response = await new Promise((resolve) => {
                    chrome.runtime.sendMessage({
                        action: 'FSSA_TRY_WRITE',
                        content: content,
                        fileName: `${fileName}.md`,
                        vaultName: vault,
                        vaultRelativePath: settings.vaultRelativePath,
                        deferOpen: deferOpen
                    }, resolve);
                });
                if (response && response.status === 'success') {
                    // deferOpen 时后台不唤起，改由调用方在合适时机唤起（回传 URL）
                    return { overlayTakenOver: false, obsidianUrl: response.obsidianUrl };
                }
            } catch (e) {
                // FSSA 尝试失败，降级到 obsidian://new
            }
        }
        // 降级：obsidian://new 尝试拼接相对路径（按段编码，保留 '/' 作为目录分隔符）
        const relPath = settings.vaultRelativePath ? settings.vaultRelativePath.replace(/^\/+|\/+$/g, '') : '';
        const pathWithName = relPath ? `${relPath}/${fileName}` : fileName;
        const encodedName = pathWithName.split('/').map(s => encodeURIComponent(s)).join('/');
        const url = `obsidian://new?vault=${encodeURIComponent(vault)}&name=${encodedName}&content=${encoded}`;
        if (deferOpen) {
            // 由调用方在进度条走满后再唤起，避免跳转打断进度浮窗
            return { overlayTakenOver: false, obsidianUrl: url };
        }
        chrome.runtime.sendMessage({ action: 'OPEN_OBSIDIAN', url: url });
        return { overlayTakenOver: false };
    } else {
        // 长内容降级：先将内容暂存到 session storage，再引导用户授权
        return new Promise((resolve) => {
            chrome.runtime.sendMessage({
                action: 'STORE_EXPORT_CONTENT',
                content: content,
                fileName: `${fileName}.md`,
                vaultName: vault,
                vaultRelativePath: settings.vaultRelativePath,
                deferOpen: deferOpen
            }, (response) => {
                // 如果后台成功通过已授权的 FSSA 句柄静默写入，则无需弹窗引导
                if (response && response.status === 'success' && response.direct) {
                    console.log('Calabash: 长对话后台静默直写成功');
                    resolve({ overlayTakenOver: false, obsidianUrl: response.obsidianUrl });
                    return;
                }
                // 否则（如未授权或授权失效）：自动打开授权小窗，并把进度浮窗切换为“等待授权”态
                chrome.runtime.sendMessage({ action: 'OPEN_TAB_AUTH' });
                showLongContentWaitingOverlay(content, `${fileName}.md`, settings);
                resolve({ overlayTakenOver: true });
            });
        });
    }
}

/**
 * 网页端长对话“等待授权”面板
 * 授权小窗已自动打开，此处仅提示用户在小窗中点击任意处完成授权，并保留下载/取消兜底
 * @param {string} content - Markdown 文本内容
 * @param {string} fileName - 文件名称（含 .md）
 * @param {Object} settings - 插件设置对象
 */
function showLongContentWaitingOverlay(content, fileName, settings) {
    if (!progressOverlayEl) {
        progressOverlayEl = document.createElement('div');
        progressOverlayEl.className = 'gourd-progress-overlay';
        const card = document.createElement('div');
        card.className = 'gourd-progress-card';
        progressOverlayEl.appendChild(card);
        document.body.appendChild(progressOverlayEl);
    }
    const card = progressOverlayEl.querySelector('.gourd-progress-card');
    if (!card) return;
    card.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'gourd-progress-header';

    const iconContainer = document.createElement('div');
    iconContainer.className = 'gourd-auth-icon-container';
    iconContainer.innerHTML = `
        <svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="#a78bfa" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="filter: drop-shadow(0 0 8px rgba(167,139,250,0.4)) !important; display: block !important; margin: 0 auto !important;">
            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
        </svg>
    `;
    header.appendChild(iconContainer);

    const title = document.createElement('div');
    title.className = 'gourd-progress-percent';
    title.style.cssText = 'font-size: 20px !important; margin-top: 8px !important;';
    title.textContent = chrome.i18n.getMessage('longReadyTitle') || '长对话保存就绪';
    header.appendChild(title);

    const desc = document.createElement('div');
    desc.className = 'gourd-progress-text';
    desc.style.cssText = 'max-width: 300px !important; line-height: 1.6 !important; margin-top: 4px !important;';
    desc.textContent = chrome.i18n.getMessage('waitingAuthTip') || '已弹出授权小窗，请在其中点击任意处完成授权。授权后长对话会自动保存。';
    header.appendChild(desc);
    card.appendChild(header);

    const btnGroup = document.createElement('div');
    btnGroup.className = 'gourd-btn-group';
    btnGroup.style.cssText = 'display: flex !important; flex-direction: column !important; width: 100% !important; gap: 10px !important; margin-top: 12px !important;';

    const dlBtn = document.createElement('button');
    dlBtn.className = 'gourd-btn-secondary';
    dlBtn.textContent = chrome.i18n.getMessage('downloadMdNote') || '直接下载 Markdown 笔记';
    dlBtn.onclick = async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const cleanName = fileName.replace(/\.md$/i, '');
        try {
            await performDownload(content, cleanName);
            await chrome.storage.session.remove('pendingExport');
            title.textContent = chrome.i18n.getMessage('downloadStartedTitle') || '已开始下载';
            desc.textContent = chrome.i18n.getMessage('downloadStartedDesc') || '长笔记已通过浏览器下载完成。';
            btnGroup.style.display = 'none';
            isExtracting = false;
            setTimeout(hideExtractionProgress, 1200);
        } catch (err) {
            console.error('长对话下载失败:', err);
        }
    };
    btnGroup.appendChild(dlBtn);

    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'gourd-btn-gray';
    cancelBtn.textContent = chrome.i18n.getMessage('cancel') || '取消';
    cancelBtn.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        chrome.storage.session.remove('pendingExport');
        isExtracting = false;
        hideExtractionProgress();
    };
    btnGroup.appendChild(cancelBtn);

    card.appendChild(btnGroup);
}

/**
 * 在页面内通过隐藏 <a> 唤起 obsidian:// 协议（不跳转当前标签页，避免打断进度浮窗）
 * @param {string} url - 完整的 obsidian:// URL
 */
function openObsidianViaAnchor(url) {
    if (!url) return;
    const a = document.createElement('a');
    a.href = url;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => a.remove(), 200);
}

/** 辅助功能：执行下载 */
async function performDownload(content, preFile) {
    const name = preFile || await generateFileName(await getSettings());
    const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = `${name}.md`; document.body.appendChild(a); a.click();
    setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 100);
}

/** 消息监听器 */
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === 'EXTRACT_ALL_CHAT') {
        handleExtractAll(request.type);
        sendResponse({ status: 'started' });
    } else if (request.action === 'TOGGLE_ROUND_BUTTONS') {
        // popup 设置变更时动态控制按钮的显示/隐藏
        applyButtonVisibility();
        sendResponse({ status: 'ok' });
    } else if (request.action === 'EXTRACT_FINISHED') {
        isExtracting = false;
        updateExtractionProgress(100, chrome.i18n.getMessage('overlaySaveSuccess') || '保存成功！已写入 Obsidian。');
        setTimeout(hideExtractionProgress, 1200);
        sendResponse({ status: 'ok' });
    } else if (request.action === 'EXTRACT_ERROR') {
        const authBtn = progressOverlayEl ? progressOverlayEl.querySelector('.gourd-btn-primary') : null;
        if (authBtn && authBtn.disabled) {
            authBtn.disabled = false;
            authBtn.textContent = authBtn.dataset.originalText || chrome.i18n.getMessage('authAndSaveBtn') || '授权并保存';
            authBtn.style.opacity = '1';
        } else {
            isExtracting = false;
            hideExtractionProgress();
        }
        sendResponse({ status: 'ok' });
    }
    return true;
});

init();
