/**
 * @fileoverview 主模块 - 适配多平台
 * @version 0.0.23
 * @author masclown
 * @license GPL-3.0
 * @copyright 2026 unibox
 * 
 * AIchat2doc - AI对话导出为Obsidian笔记
 */

/**
 * Obsidian URI 编码后最大字符数阈值
 * 超过此长度时将使用 FSSA 直写 Vault 或下载文件作为降级方案
 * macOS/Linux 支持更长的协议 URL，Windows 受 ShellExecute 限制较低
 * 由于超过 20000 字符的 URL 协议唤起在 Chrome 中常被忽略，此处调低至保守值以确保反馈
 */
const OBSIDIAN_URL_MAX_ENCODED = 15000;

/** 默认设置值 */
const DEFAULT_SETTINGS = {
    vaultName: 'Obsidian',
    vaultFolderName: '',      // FSSA 授权的文件夹名称（由 popup 设置）
    fileNameMode: 'combined',
    timestampFormat: '12',
    separator: '-',
    sourceMode: 'default',
    customSource: '',
    fileNameTemplate: '{YYYY}{MM}{DD}{HH}{mm}-{source}' + chrome.i18n.getMessage('chatLog'),
    showRoundButtons: true  // 是否在操作栏显示全量导出按钮
};

/** 工具函数：获取设置 */
function getSettings() {
    return new Promise((resolve) => {
        chrome.storage.local.get(DEFAULT_SETTINGS, (result) => {
            resolve({ ...DEFAULT_SETTINGS, ...result });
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
         * 获取 Gemini 当前会话标题
         * @returns {string} 会话标题或默认值
         */
        getChatTitle: () => document.querySelector('[data-test-id="conversation-title"], a[aria-current="page"] [class*="title"], h2[class*="title"]')?.textContent.trim() || document.title.replace(/ - (Google Gemini|Gemini).*$/, '').trim(),
        /**
         * 获取页面中的复制按钮，使用多重兼容策略（属性、Aria标签及图标文本内容匹配）
         * @returns {Array<HTMLElement>} 复制按钮节点数组
         */
        getCopyButtons: () => {
            // 限制只在 AI 回复容器中查找复制按钮，防止出现在用户发送的消息下方
            const aiContainers = Array.from(document.querySelectorAll('model-response, [data-message-author-role="model"], [data-message-author-role="assistant"]'));
            if (aiContainers.length === 0) return [];
            
            // 1. 尝试使用传统的 data-test-id 和 data-testid
            let btns = [];
            aiContainers.forEach(container => {
                const found = container.querySelectorAll('button[data-test-id="copy-button"], button[data-testid="copy-button"]');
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
                    const iconEl = btn.querySelector('mat-icon, .mat-icon, google-symbols, .google-symbols, svg');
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
        getActionBar: (btn) => btn.closest('.buttons-container-v2, .actions-container-v2, .more-menu-button-container, [role="toolbar"], .message-actions') || btn.parentElement,
        /**
         * 检查操作栏中是否已经注入了保存/导出按钮（以 model-response 容器为单位进行防重校验）
         * @param {HTMLElement} actionBar - 操作栏元素
         * @returns {boolean} 是否已注入
         */
        hasInjected: (actionBar) => {
            const container = actionBar.closest('model-response, [data-message-author-role="model"], [data-message-author-role="assistant"]') || actionBar;
            return !!container.querySelector('[data-test-id="gemini-to-obsidian-btn"]');
        },
        inject: (copyBtn, actionBar, saveHandler, downloadHandler, saveAllHandler, downloadAllHandler) => {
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
                
                const icon = btn.querySelector('mat-icon, svg, .mat-icon');
                if (icon) {
                    const svgNode = document.createElementNS("http://www.w3.org/2000/svg", "svg");
                    svgNode.setAttribute("viewBox", "0 0 16 16");
                    svgNode.setAttribute("width", "18");
                    svgNode.setAttribute("height", "18");
                    svgNode.setAttribute("fill", "currentColor");
                    svgNode.setAttribute("class", (icon.className || '').replace(/mat-ligature-font|google-symbols/g, '').trim());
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
            const obAllBtn = createBtn(copyBtn, chrome.i18n.getMessage('saveAllToObsidian') || '导出全量对话到Obsidian', pathAllObsidian, 'gemini-save-all-btn', saveAllHandler, 'aichat2doc-full-export');
            const dlAllBtn = createBtn(copyBtn, chrome.i18n.getMessage('downloadAllAsMd') || '下载全量对话到markdown', pathAllDownload, 'gemini-download-all-btn', downloadAllHandler, 'aichat2doc-full-export');
            
            // 直接将按钮插入到复制按钮后面，不再使用 wrapper 容器以减少布局干扰
            const outmostBtn = copyBtn.closest('copy-button') || copyBtn;
            outmostBtn.insertAdjacentElement('afterend', obAllBtn);
            outmostBtn.insertAdjacentElement('afterend', dlAllBtn);
            outmostBtn.insertAdjacentElement('afterend', obBtn);
            outmostBtn.insertAdjacentElement('afterend', dlBtn);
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
        getCopyButtons: () => Array.from(document.querySelectorAll('.ds-icon-button')).filter(btn => {
            const isCopyBtn = btn.querySelector('svg')?.innerHTML.includes('M6.14923 4.02032');
            if (!isCopyBtn) return false;
            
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
        inject: (copyBtn, actionBar, saveHandler, downloadHandler, saveAllHandler, downloadAllHandler) => {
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
            const obAllBtn = createBtn(copyBtn, chrome.i18n.getMessage('saveAllToObsidian') || '导出全量对话到Obsidian', "M1 2v12h4V2H1zm1 1h2v10H2V3zm1 1v1h1V4H3zm0 2v1h1V6H3zm5-4v12h4V2H8zm1 1h2v10H9V3zm1 1v1h1V4h-1zm0 2v1h1V6h-1z", 'ai-save-all-btn', saveAllHandler, 'aichat2doc-full-export');
            const dlAllBtn = createBtn(copyBtn, chrome.i18n.getMessage('downloadAllAsMd') || '下载全量对话到markdown', "M8 10l-4-4h2V1h4v5h2L8 10zM1 11v3h14v-3H1zm1 1h12v1H2v-1z", 'ai-download-all-btn', downloadAllHandler, 'aichat2doc-full-export');
            copyBtn.insertAdjacentElement('afterend', obAllBtn);
            copyBtn.insertAdjacentElement('afterend', dlAllBtn);
            copyBtn.insertAdjacentElement('afterend', obBtn);
            copyBtn.insertAdjacentElement('afterend', dlBtn);
        },
        getContentNode: (actionBar) => {
            let currentEl = actionBar;
            while (currentEl && currentEl !== document.body) { const parent = currentEl.parentElement; if (!parent) break; const mdNodes = Array.from(parent.querySelectorAll('.ds-markdown')); if (mdNodes.length > 0) return mdNodes[mdNodes.length - 1]; currentEl = parent; }
            return null;
        },
        cleanDOM: (clone) => {
            clone.querySelectorAll('button, svg').forEach(n => n.remove());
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
            const allMessages = document.querySelectorAll('.fbb3730b, .ds-markdown');
            const rounds = [];
            let currentUser = null;
            allMessages.forEach(node => {
                if (node.classList.contains('fbb3730b')) {
                    currentUser = node;
                } else if (node.classList.contains('ds-markdown') && currentUser) {
                    rounds.push({ userNode: currentUser, aiNode: node, anchorNode: node });
                    currentUser = null;
                }
            });
            return rounds;
        },
        getUserContentNode: (userNode) => userNode,
        getAIContentNode: (aiNode) => aiNode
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
        inject: (copyBtn, actionBar, saveHandler, downloadHandler, saveAllHandler, downloadAllHandler) => {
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
            const obAllBtn = createBtn(chrome.i18n.getMessage('saveAllToObsidian') || '导出全量对话到Obsidian', 'M1 2v12h4V2H1zm1 1h2v10H2V3zm1 1v1h1V4H3zm0 2v1h1V6H3zm5-4v12h4V2H8zm1 1h2v10H9V3zm1 1v1h1V4h-1zm0 2v1h1V6h-1z', 'kimi-save-all-btn', saveAllHandler, 'aichat2doc-full-export');
            const dlAllBtn = createBtn(chrome.i18n.getMessage('downloadAllAsMd') || '下载全量对话到markdown', 'M8 10l-4-4h2V1h4v5h2L8 10zM1 11v3h14v-3H1zm1 1h12v1H2v-1z', 'kimi-download-all-btn', downloadAllHandler, 'aichat2doc-full-export');
            // 插入到复制按钮后面
            copyBtn.insertAdjacentElement('afterend', obAllBtn);
            copyBtn.insertAdjacentElement('afterend', dlAllBtn);
            copyBtn.insertAdjacentElement('afterend', obBtn);
            copyBtn.insertAdjacentElement('afterend', dlBtn);
        },
        /** 从操作栏向上回溯找到 AI 回复的 markdown 内容区域 */
        getContentNode: (actionBar) => {
            // 操作栏在 .segment-content 同级，内容在 .segment-content-box > .markdown-container
            const segContent = actionBar.closest('.segment-content') || actionBar.closest('[class*="segment"]');
            if (segContent) {
                return segContent.querySelector('.markdown-container') || segContent.querySelector('.markdown');
            }
            return null;
        },
        /** Kimi 特定 DOM 清理：移除操作按钮、代码块头部复制按钮、搜索结果卡片等 */
        cleanDOM: (clone) => {
            clone.querySelectorAll('.segment-assistant-actions, .segment-user-actions, .icon-button, .simple-button, .toolcall-container, .okc-cards-container, svg, button').forEach(n => n.remove());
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
        getAIContentNode: (node) => node.querySelector('.markdown-container') || node.querySelector('.markdown') || node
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
        inject: (copyBtn, actionBar, saveHandler, downloadHandler, saveAllHandler, downloadAllHandler) => {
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
            const obAllBtn = createBtn(chrome.i18n.getMessage('saveAllToObsidian') || '导出全量对话到Obsidian', 'M1 2v12h4V2H1zm1 1h2v10H2V3zm1 1v1h1V4H3zm0 2v1h1V6H3zm5-4v12h4V2H8zm1 1h2v10H9V3zm1 1v1h1V4h-1zm0 2v1h1V6h-1z', 'doubao-save-all-btn', saveAllHandler, 'aichat2doc-full-export');
            const dlAllBtn = createBtn(chrome.i18n.getMessage('downloadAllAsMd') || '下载全量对话到markdown', 'M8 10l-4-4h2V1h4v5h2L8 10zM1 11v3h14v-3H1zm1 1h12v1H2v-1z', 'doubao-download-all-btn', downloadAllHandler, 'aichat2doc-full-export');
            // 插入到复制按钮后面
            copyBtn.insertAdjacentElement('afterend', obAllBtn);
            copyBtn.insertAdjacentElement('afterend', dlAllBtn);
            copyBtn.insertAdjacentElement('afterend', obBtn);
            copyBtn.insertAdjacentElement('afterend', dlBtn);
        },
        /** 从操作栏向上查找 AI 回复内容节点 */
        getContentNode: (actionBar) => {
            // 操作栏与消息内容在同一个 message_container 中
            const container = actionBar.closest('[data-testid="receive_message"]') || actionBar.closest('[data-testid="union_message"]') || actionBar.closest('[data-testid="message_container"]');
            if (container) {
                // 优先寻找 flow-markdown-body（AI回复的渲染内容）
                return container.querySelector('.flow-markdown-body') || container.querySelector('[data-testid="message_text_content"]');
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
        /** 获取对话轮次节点（Doubao 使用 union_message 包裹每条消息） */
        getRoundNodes: () => {
            const allMessages = document.querySelectorAll('[data-testid="union_message"]');
            const rounds = [];
            let currentUser = null;
            allMessages.forEach(msg => {
                // 通过是否包含 receive_message 来区分用户/AI
                if (msg.querySelector('[data-testid="receive_message"]')) {
                    if (currentUser) {
                        rounds.push({ userNode: currentUser, aiNode: msg, anchorNode: msg });
                        currentUser = null;
                    }
                } else if (msg.querySelector('[data-testid="send_message"]') || msg.querySelector('.message.sent')) {
                    currentUser = msg;
                }
            });
            return rounds;
        },
        /** 提取用户消息文本内容 */
        getUserContentNode: (node) => node.querySelector('[data-testid="message_text_content"]') || node.querySelector('.message-content') || node,
        /** 提取 AI 回复渲染的 markdown 内容 */
        getAIContentNode: (node) => node.querySelector('.flow-markdown-body') || node.querySelector('[data-testid="message_text_content"]') || node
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
            return Array.from(document.querySelectorAll('[class*="leftArea"], [class*="answerToolsContent"]'))
                .map(bar => bar.querySelector('button, [data-icon-type]') || bar.lastElementChild || bar)
                .filter(Boolean);
        },
        /** 操作栏是含复制按钮的 leftArea 容器 */
        getActionBar: (btn) => btn.closest('[class*="leftArea"]') || btn.closest('[class*="answerToolsContent"]') || btn.closest('.flex.gap-4') || btn.parentElement,
        /** 检查操作栏中是否已注入导出按钮 */
        hasInjected: (actionBar) => actionBar.querySelector('[data-test-id="qianwen-to-obsidian-btn"]'),
        /** 注入单条导出 + 全量导出按钮 */
        inject: (copyBtn, actionBar, saveHandler, downloadHandler, saveAllHandler, downloadAllHandler) => {
            /**
             * 创建一个与千问原生操作按钮风格一致的按钮
             */
            const createBtn = (title, svgPath, id, handler, extraClass) => {
                const btn = document.createElement('button');
                btn.className = 'relative inline-flex items-center justify-center gap-1 whitespace-nowrap align-middle font-normal transition-[opacity,shadow,transform] duration-200 focus-visible:outline-none ring-none cursor-pointer px-2 rounded-6 text-secondary h-6';
                if (extraClass) btn.classList.add(extraClass);
                btn.setAttribute('data-test-id', id);
                btn.title = title;
                btn.setAttribute('aria-label', title);
                btn.type = 'button';
                btn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="${svgPath}"/></svg>`;
                btn.onclick = (e) => { e.preventDefault(); e.stopPropagation(); handler(); };
                return btn;
            };
            // 单条导出按钮
            const obBtn = createBtn(chrome.i18n.getMessage('saveToObsidian'), 'M2 2v12h10V2H2zm1 1h8v10H3V3zm1 2v1h6V5H4zm0 2v1h6V7H4zm0 2v1h4V9H4z', 'qianwen-to-obsidian-btn', () => saveHandler(actionBar));
            const dlBtn = createBtn(chrome.i18n.getMessage('downloadAsMd'), 'M8 12l-4-4h2.5V3h3v5H12L8 12zM3 13v2h10v-2H3z', 'qianwen-download-md-btn', () => downloadHandler(actionBar));
            // 全量导出按钮
            const obAllBtn = createBtn(chrome.i18n.getMessage('saveAllToObsidian') || '导出全量对话到Obsidian', 'M1 2v12h4V2H1zm1 1h2v10H2V3zm1 1v1h1V4H3zm0 2v1h1V6H3zm5-4v12h4V2H8zm1 1h2v10H9V3zm1 1v1h1V4h-1zm0 2v1h1V6h-1z', 'qianwen-save-all-btn', saveAllHandler, 'aichat2doc-full-export');
            const dlAllBtn = createBtn(chrome.i18n.getMessage('downloadAllAsMd') || '下载全量对话到markdown', 'M8 10l-4-4h2V1h4v5h2L8 10zM1 11v3h14v-3H1zm1 1h12v1H2v-1z', 'qianwen-download-all-btn', downloadAllHandler, 'aichat2doc-full-export');
            // 插入到操作栏中、复制按钮后面
            const parent = copyBtn.parentElement || actionBar;
            copyBtn.insertAdjacentElement('afterend', obAllBtn);
            copyBtn.insertAdjacentElement('afterend', dlAllBtn);
            copyBtn.insertAdjacentElement('afterend', obBtn);
            copyBtn.insertAdjacentElement('afterend', dlBtn);
        },
        /** 从操作栏向上查找对应的 AI 回复内容区 */
        getContentNode: (actionBar) => {
            // 操作栏在 .mt-4 中，与 tongyi-markdown 内容同在一个父容器内
            const parent = actionBar.closest('[class*="content-"]') || actionBar.closest('[class*="msg-"]') || actionBar.parentElement?.parentElement;
            if (parent) {
                return parent.querySelector('.tongyi-markdown') || parent.querySelector('[class*="tongyi-markdown"]');
            }
            return null;
        },
        /** Qianwen 特定 DOM 清理 */
        cleanDOM: (clone) => {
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
            // 千问的对话结构：通过 tongyi-markdown 和 bubble 类来区分 AI/用户
            const allNodes = document.querySelectorAll('[class*="content-"]:not([class*="answerTools"]):not([class*="leftArea"])');
            const rounds = [];
            let currentUser = null;
            // 更通用的方法：查找所有直接包含用户气泡或AI markdown的节点
            const userBubbles = document.querySelectorAll('[class*="bubble"]:not(.tongyi-markdown)');
            const aiMarkdowns = document.querySelectorAll('.tongyi-markdown');
            // 按照 DOM 顺序配对
            const allItems = [];
            userBubbles.forEach(b => {
                if (!b.closest('.tongyi-markdown')) allItems.push({ type: 'user', node: b });
            });
            aiMarkdowns.forEach(m => allItems.push({ type: 'ai', node: m }));
            // 按 DOM 位置排序
            allItems.sort((a, b) => {
                const pos = a.node.compareDocumentPosition(b.node);
                return pos & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
            });
            allItems.forEach(item => {
                if (item.type === 'user') {
                    currentUser = item.node;
                } else if (item.type === 'ai' && currentUser) {
                    rounds.push({ userNode: currentUser, aiNode: item.node, anchorNode: item.node });
                    currentUser = null;
                }
            });
            return rounds;
        },
        /** 提取用户消息内容 */
        getUserContentNode: (node) => node,
        /** 提取 AI 回复内容 */
        getAIContentNode: (node) => node
    },
    minimax: {
        name: 'Minimax',
        match: () => window.location.hostname.includes('agent.minimaxi.com'),
        /** 获取聊天标题 */
        getChatTitle: () => document.title.replace(/ - MiniMax.*$/, '').trim(),
        /** 查找 AI 回复中的操作区可靠锚点 */
        getCopyButtons: () => {
            return Array.from(document.querySelectorAll('[data-msg-id]'))
                .map(msg => msg.querySelector('.absolute.bottom-\\[0px\\] div[class*="cursor-pointer"]') || msg.querySelector('.message.received [class*="cursor-pointer"]'))
                .filter(Boolean);
        },
        /** 操作栏是消息底部的操作区域 */
        getActionBar: (btn) => btn.closest('.absolute') || btn.closest('[data-msg-id]') || btn.parentElement,
        /** 检查是否已注入 */
        hasInjected: (actionBar) => actionBar.querySelector('[data-test-id="minimax-to-obsidian-btn"]'),
        /** 注入单条导出 + 全量导出按钮 */
        inject: (copyBtn, actionBar, saveHandler, downloadHandler, saveAllHandler, downloadAllHandler) => {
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
            const obAllBtn = createBtn(chrome.i18n.getMessage('saveAllToObsidian') || '导出全量对话到Obsidian', 'M1 2v12h4V2H1zm1 1h2v10H2V3zm1 1v1h1V4H3zm0 2v1h1V6H3zm5-4v12h4V2H8zm1 1h2v10H9V3zm1 1v1h1V4h-1zm0 2v1h1V6h-1z', 'minimax-save-all-btn', saveAllHandler, 'aichat2doc-full-export');
            const dlAllBtn = createBtn(chrome.i18n.getMessage('downloadAllAsMd') || '下载全量对话到markdown', 'M8 10l-4-4h2V1h4v5h2L8 10zM1 11v3h14v-3H1zm1 1h12v1H2v-1z', 'minimax-download-all-btn', downloadAllHandler, 'aichat2doc-full-export');
            // 插入到操作区
            copyBtn.insertAdjacentElement('afterend', obAllBtn);
            copyBtn.insertAdjacentElement('afterend', dlAllBtn);
            copyBtn.insertAdjacentElement('afterend', obBtn);
            copyBtn.insertAdjacentElement('afterend', dlBtn);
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
                const isSent = msg.querySelector('.message.sent');
                const isReceived = msg.querySelector('.message.received .matrix-markdown');
                if (isSent) {
                    currentUser = msg;
                } else if (isReceived && currentUser) {
                    rounds.push({ userNode: currentUser, aiNode: msg, anchorNode: msg });
                    currentUser = null;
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
 * 获取包含当前操作栏和内容的 AI 消息最外层公共容器（全平台保底防重）
 * @param {HTMLElement} contentEl - 内容节点
 * @param {HTMLElement} actionBar - 操作栏节点
 * @returns {HTMLElement|null} 公共容器节点
 */
function getMessageContainer(contentEl, actionBar) {
    if (contentEl) {
        const msgContainer = contentEl.closest('model-response, [data-message-author-role="model"], [data-message-author-role="assistant"], article, .message, [class*="message-wrap"]') || contentEl.parentElement;
        if (msgContainer) return msgContainer;
    }
    return actionBar ? (actionBar.closest('model-response, [data-message-author-role="model"], [data-message-author-role="assistant"], article, .message') || actionBar.parentElement || actionBar) : null;
}

/** 核心逻辑：初始化注入按钮 */
function init() {
    const platform = getCurrentPlatform();
    if (!platform) return;
    let isThrottling = false;
    const observer = new MutationObserver(() => {
        if (isThrottling) return;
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
                        if (contentEl && contentEl.getAttribute('data-aichat2doc-injected') !== 'true') {
                            contentEl.setAttribute('data-aichat2doc-injected', 'true');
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
                                () => handleExtractAll('download')
                            );
                            // 标记内容节点以供后备检测
                            if (contentEl) {
                                contentEl.setAttribute('data-aichat2doc-injected', 'true');
                            }
                        } catch (e) {
                            console.error('AIchat2doc Injection Error:', e);
                        }
                    }
                }
            });
            // 应用全量导出按钮的显示/隐藏设置
            applyFullExportVisibility();
        }, 300);
    });
    observer.observe(document.body, { childList: true, subtree: true });
}

/**
 * 根据 showRoundButtons 设置控制全量导出按钮的显示/隐藏
 * 作用于页面中所有带 .aichat2doc-full-export 类名的按钮
 */
async function applyFullExportVisibility() {
    const settings = await getSettings();
    const display = settings.showRoundButtons ? '' : 'none';
    document.querySelectorAll('.aichat2doc-full-export').forEach(el => {
        el.style.display = display;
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
    md = md.replace(/\n\s+(\`\`\`)\n/g, '\n$1\n\n');
    
    if (type === 'save') await performSave(md);
    else await performDownload(md);
}

/** 核心处理：全量提取动作 */
async function handleExtractAll(actionType) {
    const platform = getCurrentPlatform();
    if (!platform) return;

    // 1. 自动滚动加载历史（各平台滚动容器选择器）
    const scrollContainer = document.querySelector('main [role="log"]') || document.querySelector('[class*="chat-scroll-container"]') || document.querySelector('.ds-scroll-area-content') || document.querySelector('[class*="scroll-container"]') || document.querySelector('[class*="chat-list"]') || window;
    let lastH = 0, noChange = 0;
    for (let i = 0; i < 30; i++) {
        chrome.runtime.sendMessage({ action: 'EXTRACT_PROGRESS', progress: `${Math.round((i/30)*100)}%` });
        if (scrollContainer === window) window.scrollTo(0, 0); else scrollContainer.scrollTop = 0;
        await new Promise(r => setTimeout(r, 1500));
        const curH = scrollContainer === window ? document.documentElement.scrollHeight : scrollContainer.scrollHeight;
        if (curH === lastH) { if (++noChange >= 3) break; } else { noChange = 0; lastH = curH; }
    }
    chrome.runtime.sendMessage({ action: 'EXTRACT_PROGRESS', progress: '100%' });

    // 2. 提取对话节点
    const selectors = { 'Gemini': 'user-query, model-response, [data-message-author-role="user"], [data-message-author-role="model"], [data-message-author-role="assistant"], article[data-author]', 'DeepSeek': '.fbb3730b, .ds-markdown', 'Kimi': '.segment-content', 'Doubao': '[data-testid="union_message"]', 'Qianwen': '[class*="bubble"], .tongyi-markdown', 'Minimax': '[data-msg-id]' };
    const selector = selectors[platform.name] || '.ds-markdown, .markdown, [id*="model-response-message-content"]';
    let nodes = Array.from(document.querySelectorAll(selector));
    if (nodes.length === 0) nodes = Array.from(document.querySelectorAll('.ds-markdown, .markdown, [id*="model-response-message-content"]'));
    
    if (nodes.length === 0) { chrome.runtime.sendMessage({ action: 'EXTRACT_ERROR', errorKey: 'noChatFound' }); return; }

    // 3. 转换并合并
    let fullMd = '', round = 0;
    nodes.forEach(node => {
        const contentNode = node.querySelector('.ds-markdown, .markdown, .markdown-container, .flow-markdown-body, .tongyi-markdown, .matrix-markdown, [id*="model-response-message-content"], message-content, response-element, .user-query-content, .user-content, [data-testid="message_text_content"], .message-content') || node;
        const isUser = node.tagName.toLowerCase() === 'user-query' || node.getAttribute('data-message-author-role') === 'user' || node.getAttribute('data-author') === 'user' || node.classList.contains('fbb3730b') || node.querySelector('.user-content') !== null || node.querySelector('[data-testid="send_message"]') !== null || node.querySelector('.message.sent') !== null || (node.matches('[class*="bubble"]') && !node.classList.contains('tongyi-markdown')) || node.closest('[class*="user"], [class*="human"], [data-testid*="user"]') !== null || node.querySelector('[class*="user"], [data-testid*="user"]') !== null;
        
        const clone = contentNode.cloneNode(true);
        if (isUser && platform.name === 'Gemini') { clone.querySelectorAll('.aria-label-only, .v-aria-label, [aria-label*="你说"], [aria-label*="You said"]').forEach(el => el.remove()); }
        platform.cleanDOM(clone);
        
        let md = turndownService.turndown(clone.innerHTML);
        if (!md?.trim()) return;

        // 提取时间戳（仅针对 Gemini 平台）
        let timeStr = '';
        if (isUser && platform.name === 'Gemini') {
            const timeMatch = md.match(/(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})/);
            if (timeMatch) {
                timeStr = `${timeMatch[1]}\n\n`;
                // 移除时间戳，并清理前后的空行
                md = md.replace(/\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}/, '');
            }
            // 彻底清理“你说”和多余空行
            md = md.replace(/\n*(你说|You said)\n*/g, '\n').trim();
        }

        // 1. 确保代码块起始符前有空行，并移除起始符前的所有缩进空格
        md = md.replace(/([^\n])(\s*\`\`\`)/g, '$1\n\n$2');
        md = md.replace(/^\s+(\`\`\`)/gm, '$1'); 

        let h1 = ''; if (isUser) { round++; h1 = `# 第 ${round} 轮对话\n\n`; }
        const h2 = isUser ? `## 我\n\n` : `## ${platform.name}\n\n`;
        fullMd += `${h1}${timeStr}${h2}${md}\n\n---\n\n`;
    });

    // 4. 执行结果
    try {
        const settings = await getSettings();
        const preFile = await generateFileName(settings);
        
        if (actionType === 'download') {
            await performDownload(fullMd, preFile);
            chrome.runtime.sendMessage({ action: 'EXTRACT_FINISHED' });
        } else {
            await performSave(fullMd, preFile);
            // 注意：FSSA 路径下 EXTRACT_FINISHED 将由 popup 完成写入后发出
            if (!settings.vaultFolderName && encodeURIComponent(fullMd).length < OBSIDIAN_URL_MAX_ENCODED) {
                chrome.runtime.sendMessage({ action: 'EXTRACT_FINISHED' });
            }
        }
    } catch (err) { chrome.runtime.sendMessage({ action: 'EXTRACT_ERROR', errorKey: 'saveFailed' }); }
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

/**
 * 辅助功能：执行保存到 Obsidian
 * 只要 Markdown 编码后的长度低于 URL 最大阈值（约15000字符，覆盖99%场景），
 * 不论是否已配置本地授权文件夹，都将直接拼接相对路径并使用 obsidian://new 协议由 background.js 统一安全唤起，
 * 从而在“第一次点击”时便直接调起 Obsidian，无需用户去点右上角图标进行二次操作。
 * 若内容超长，则安全降级为暂存并提示。
 * @param {string} content - Markdown 笔记内容
 * @param {string} [preFile] - 指定的文件名（若不传则由配置规则自动生成）
 * @param {string} [preVault] - 指定的 Obsidian 库名（若不传则默认从配置获取）
 */
async function performSave(content, preFile, preVault) {
    const settings = await getSettings();
    const vault = preVault || settings.vaultName || 'Obsidian';
    const fileName = preFile || await generateFileName(settings);
    
    const encoded = encodeURIComponent(content);

    if (encoded.length < OBSIDIAN_URL_MAX_ENCODED) {
        // 短内容：直接通过 obsidian://new 协议中继唤起，支持自定义相对目录（从配置获取并拼入 name）
        const relPath = settings.vaultRelativePath ? settings.vaultRelativePath.replace(/^\/+|\/+$/g, '') : '';
        const pathWithName = relPath ? `${relPath}/${fileName}` : fileName;
        const url = `obsidian://new?vault=${encodeURIComponent(vault)}&name=${encodeURIComponent(pathWithName)}&content=${encoded}`;
        chrome.runtime.sendMessage({ action: 'OPEN_OBSIDIAN', url: url });
    } else {
        // 长内容降级：先将内容暂存到 session storage，再通过 popup 的直写写入
        const hasFolder = !!settings.vaultFolderName;
        chrome.runtime.sendMessage({
            action: 'STORE_EXPORT_CONTENT',
            content: content,
            fileName: `${fileName}.md`,
            vaultName: vault
        }, (response) => {
            // 如果后台成功直接通过已授权的 FSSA 句柄静默写入并唤起了客户端，则无需弹窗引导
            if (response && response.status === 'success' && response.direct) {
                console.log('AIchat2doc: 长对话后台静默直写成功');
                return;
            }
            // 否则（如未授权或授权失效），降级为提示弹窗并等待用户点击悬浮窗
            const noticeMsg = hasFolder 
                ? `对话较长，已自动就绪，请点击浏览器右上角插件图标（已尝试自动打开），即可将文件存入：${settings.vaultFolderName}`
                : (chrome.i18n.getMessage('longContentNotice') || '内容过长，请点击插件图标以继续保存。');
            alert(noticeMsg);
        });
    }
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
        // popup 设置变更时动态控制全量导出按钮的显示/隐藏
        applyFullExportVisibility();
        sendResponse({ status: 'ok' });
    }
    return true;
});

init();
