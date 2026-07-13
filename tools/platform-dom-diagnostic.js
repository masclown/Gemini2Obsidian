/**
 * @fileoverview 平台 DOM 适配 · 一次性综合诊断工具（浏览器控制台脚本）
 * @description
 *   当某个 AI 平台改版、导致本扩展"按钮消失 / 保存无内容 / 内容不完整 / 标题错误 / 全量不全"时，
 *   在【该平台网页】打开一个"含 AI 回复"的对话，把下方 DIAGNOSTIC_SNIPPET 整段贴进控制台运行，
 *   一次即可拿到定位问题所需的全部信息（结果自动复制到剪贴板）。
 *
 * 使用：
 *   1. 浏览器（Edge/Chrome）打开目标平台，进入一个含 AI 回复的对话。
 *   2. F12 -> Console；若提示 "allow pasting"，先输入 allow pasting 回车。
 *   3. 贴入 DIAGNOSTIC_SNIPPET 整段并回车 -> 结果已复制，直接粘贴回来即可。
 *
 * 报告板块（9 段）：
 *   1) 基本信息：host / url / 识别到的平台
 *   2) 标题来源：document.title + 页面里可能的会话标题元素（对 getChatTitle 有用）
 *   3) 选择器体检：本扩展依赖的选择器当前命中数，"[X] = 0" 即已失效需更新
 *   4) 正文相关类名：页面里所有含 markdown/md-/content/answer/message 的 class（找新正文容器）
 *   5) 会话行分类：AI 正文锚点、会话列表容器、每条消息标注 AI/USR 及用户标记(send-msg/user-content/q-wrapper)
 *   6) 按钮/工具栏：复制类按钮位置(inMarkdown/inCode) + 锚点按钮祖先链的 display/flexDir/pos（排查竖排/错位/跑进代码块）
 *   7) 结构树：最后一条 AI / 用户消息的 DOM 子树（含每节点文字长度，用来找正文/操作栏容器）
 *   8) 文件/附件卡片：候选元素 + 是否存在可用 href（判断能否解析下载链接）
 *   9) 滚动容器 & 虚拟列表：overflow 滚动容器候选 + 虚拟列表迹象（排查全量导出加载/采集）
 *
 * 拿到新选择器后去哪里改（content.js -> PLATFORMS[平台] / handleExtractAll）：
 *   getChatTitle(标题) · getCopyButtons/getActionBar(按钮) · getContentNode(单条正文) · cleanDOM(去噪/文件卡片)
 *   getRoundNodes/getUserContentNode/getAIContentNode 与 handleExtractAll 的 selectors/contentSelectors/isUser/scrollContainer(全量导出)
 *   getMessageContainer(注入防重容器集合)
 *
 * 维护约定：改了 content.js 的平台选择器，请同步更新下方 REG，让"选择器体检"始终有效。
 */

/* ===================== DIAGNOSTIC_SNIPPET (复制以下整段到控制台) ===================== */
(() => {
    // 平台注册表：平台名 / 匹配规则 / AI 正文锚点 / 本扩展依赖的关键选择器（用于体检）
    const REG = [
        {
            name: 'Qianwen', test: /qianwen|tongyi/, aiContent: '.qk-markdown',
            selectors: [
                ['AI答案卡片(getCopyButtons锚点父)', '.chat-answers-card-wrap'],
                ['工具栏图标按钮(注入锚点)', '.chat-answers-card-wrap div[class*="cursor-pointer"][class*="size-6"]'],
                ['AI正文(getContentNode)', '.qk-markdown'],
                ['文件卡片(cleanDOM转📎;无下载URL)', '.report-file-item'],
                ['轮次列表容器(全量导出)', '.message-list-content-container'],
                ['用户提问包裹(全量导出)', '[class*="message-select-wrapper-question"]'],
                ['用户提问正文', '.chat-question-wrap'],
                ['旧正文类(已弃用)', '.tongyi-markdown'],
            ],
        },
        {
            name: 'MiniMax', test: /minimaxi/, aiContent: '.matrix-markdown',
            selectors: [
                ['消息容器', '[data-msg-id]'],
                ['会话标题(getChatTitle)', '[data-testid="chat-topbar-root"] .text-body-strong'],
                ['AI正文外层(getContentNode)', '.matrix-markdown.message-content'],
                ['AI正文', '.matrix-markdown'],
                ['横向操作栏(getActionBar,注入行)', '[data-testid="message-actions"]'],
                ['复制按钮包裹(getCopyButtons锚点)', '[data-testid="message-copy-button"]'],
            ],
        },
        {
            name: 'Doubao', test: /doubao/, aiContent: '.md-box-root',
            selectors: [
                ['操作栏(getCopyButtons/getActionBar)', '.message-action-button-main'],
                ['AI正文根(getContentNode,用户与AI均用此类)', '.md-box-root'],
                ['消息行(全量导出节点)', '.v_list_row'],
                ['滚动容器(全量导出,虚拟列表需增量采集)', '[class*="v_list_scroller"]'],
                ['用户提问气泡标记(全量导出isUser)', '[class*="send-msg"]'],
                ['旧正文类(已弃用)', '.flow-markdown-body'],
                ['旧消息testid(已弃用)', '[data-testid="union_message"]'],
            ],
        },
        {
            name: 'Kimi', test: /kimi/, aiContent: '.markdown-container',
            selectors: [
                ['消息段(getRoundNodes)', '.segment-content'],
                ['AI正文外层(getContentNode)', '.segment-content-box'],
                ['AI正文块', '.markdown-container'],
                ['操作栏(getActionBar)', '.segment-assistant-actions-content'],
                ['按钮锚点', '.segment-assistant-actions-content .icon-button'],
            ],
        },
        {
            name: 'DeepSeek', test: /deepseek/, aiContent: '.ds-assistant-message-main-content',
            selectors: [
                ['消息容器(getRoundNodes)', '.ds-message'],
                ['AI答案主体(getContentNode)', '.ds-assistant-message-main-content'],
                ['markdown块(含思考,慎用)', '.ds-markdown'],
                ['消息级复制按钮(getCopyButtons,inMarkdown=false)', '.ds-button--iconLabelTertiary'],
                ['代码块复制按钮(需排除)', '.md-code-block-banner .ds-button'],
            ],
        },
        {
            name: 'Gemini', test: /gemini\.google/, aiContent: '[id*="model-response-message-content"]',
            selectors: [
                ['AI回复容器', 'model-response'],
                ['AI正文(getContentNode)', '[id*="model-response-message-content"]'],
                ['复制按钮', 'copy-button button'],
                ['用户提问', 'user-query'],
            ],
        },
    ];

    const H = location.hostname;
    const P = REG.find(p => p.test.test(H));
    const L = [];
    const add = (...a) => L.push(a.join(''));
    const sec = t => { add(''); add('===== ' + t + ' ====='); };
    const clsOf = e => (e && typeof e.className === 'string') ? e.className : '';
    const desc = e => {
        if (!e) return 'null';
        const c = clsOf(e).split(/\s+/).filter(Boolean).slice(0, 4).join('.');
        const tid = e.getAttribute && e.getAttribute('data-testid');
        const mid = e.hasAttribute && e.hasAttribute('data-msg-id');
        return e.tagName.toLowerCase() + (c ? '.' + c : '') + (tid ? '[testid=' + tid + ']' : '') + (mid ? '[msgid]' : '');
    };
    const txt = (e, n) => ((e && e.innerText) || '').trim().replace(/\s+/g, ' ').slice(0, n || 24);
    const safe = (label, fn) => { try { fn(); } catch (err) { add('(' + label + ' 出错: ' + err.message + ')'); } };
    const lca = (a, b) => { const S = new Set(); let x = a; while (x) { S.add(x); x = x.parentElement; } let y = b; while (y) { if (S.has(y)) return y; y = y.parentElement; } return document.body; };

    // 1. 基本信息
    sec('1. 基本信息');
    add('HOST: ' + H);
    add('URL: ' + location.href.slice(0, 140));
    add('PLATFORM: ' + (P ? P.name : 'UNKNOWN(未识别为目标平台)'));

    // 2. 标题来源
    safe('TITLE', () => {
        sec('2. 标题来源(getChatTitle)');
        add('document.title: «' + document.title + '»');
        const cands = new Set();
        ['[data-testid*="topbar"]', '[class*="chat-title"]', '[class*="conversation-title"]', '.chat-header-content h2',
            '[class*="topbar"] [class*="text-body"]', '[class*="active"] [class*="truncate"]', '[aria-current] [class*="truncate"]'].forEach(s => {
            try { document.querySelectorAll(s).forEach(e => { const t = txt(e, 60); if (t && t.length < 60) cands.add('«' + t + '»  [' + desc(e) + ']'); }); } catch (e) {}
        });
        [...cands].slice(0, 8).forEach(c => add('  候选: ' + c));
    });

    // 3. 选择器体检
    if (P) safe('HEALTH', () => {
        sec('3. 选择器体检 (0=已失效需更新)');
        P.selectors.forEach(([label, sel]) => { let n; try { n = document.querySelectorAll(sel).length; } catch (e) { n = 'ERR'; } add('  ' + (n === 0 ? '[X] ' : '[OK] ') + label + ' = ' + n + '  | ' + sel); });
    });

    // 4. 正文相关类名
    safe('MD', () => {
        sec('4. 正文相关类名(markdown/md-/content/answer/message)');
        const set = new Set();
        document.querySelectorAll('[class]').forEach(e => clsOf(e).split(/\s+/).forEach(c => {
            if (/markdown|md-box|md-code|matrix|content|answer|message/i.test(c) && !/^(md:|hover|group)/.test(c)) set.add(c);
        }));
        add('  ' + [...set].slice(0, 48).join('  '));
    });

    // 5. 会话行分类
    const aiSel = P ? P.aiContent : '.markdown, [class*="markdown"]';
    let container = null;
    safe('CONV', () => {
        sec('5. 会话结构 (行分类 AI/USR)');
        const ais = [...document.querySelectorAll(aiSel)];
        add('AI锚点(' + aiSel + '): ' + ais.length);
        if (!ais.length) { add('>> 无AI正文锚点：请确认已打开"含AI回复"的对话'); return; }
        container = ais.length > 1 ? lca(ais[0], ais[ais.length - 1]) : (() => { let x = ais[0]; for (let i = 0; i < 6 && x.parentElement; i++) x = x.parentElement; return x; })();
        add('列表容器: ' + desc(container) + ' children=' + container.children.length);
        [...container.children].forEach((r, i) => {
            const t = (r.innerText || '').trim().length; if (!t) return;
            const isAI = (r.matches && r.matches(aiSel)) || !!r.querySelector(aiSel);
            const marks = [];
            if (r.querySelector && r.querySelector('[class*="send-msg"]')) marks.push('send-msg');
            if (r.querySelector && r.querySelector('.user-content')) marks.push('user-content');
            if ((r.matches && r.matches('[class*="message-select-wrapper-question"]')) || (r.querySelector && r.querySelector('[class*="message-select-wrapper-question"]'))) marks.push('q-wrapper');
            add('  [' + i + '] ' + (isAI ? 'AI ' : 'USR') + ' ' + desc(r) + ' len=' + t + (marks.length ? ' {' + marks.join(',') + '}' : '') + ' «' + txt(r, 22) + '»');
        });
    });

    // 6. 按钮/工具栏
    safe('BTN', () => {
        sec('6. 复制/操作按钮 & 工具栏布局');
        const btns = [...document.querySelectorAll('button, [role="button"], [class*="cursor-pointer"], .ds-button')].filter(b => {
            const s = (b.getAttribute('aria-label') || '') + (b.title || '') + (b.textContent || '').slice(0, 10);
            const svg = b.querySelector('svg');
            return /复制|copy/i.test(s) || (svg && /M6\.1492/.test(svg.innerHTML));
        });
        add('复制类按钮: ' + btns.length);
        btns.slice(0, 8).forEach((b, i) => {
            const inMd = !!b.closest('[class*="markdown"], .ds-assistant-message-main-content, .md-box-root');
            const inCode = !!b.closest('pre, [class*="code-block"], [class*="md-code"]');
            add('  [' + i + '] inMd=' + inMd + ' inCode=' + inCode + ' ' + desc(b));
        });
        const anchor = btns.find(b => !b.closest('[class*="markdown"], .md-box-root, pre, [class*="code-block"]')) || btns[0];
        if (anchor) { add('  --- 锚点按钮祖先链布局(排查竖排/错位) ---'); let p = anchor; for (let i = 0; i < 6 && p && p !== document.body; i++) { const cs = getComputedStyle(p); add('   [' + i + '] ' + desc(p) + ' display=' + cs.display + ' flexDir=' + cs.flexDirection + ' pos=' + cs.position); p = p.parentElement; } }
    });

    // 7. 结构树
    safe('TREE', () => {
        sec('7. 结构树 (最后AI / 最后USER 消息)');
        if (!container) { add('(无会话容器，跳过)'); return; }
        let lastAI = null, lastUser = null;
        [...container.children].forEach(r => { if (!(r.innerText || '').trim()) return; const isAI = (r.matches && r.matches(aiSel)) || !!r.querySelector(aiSel); if (isAI) lastAI = r; else lastUser = r; });
        const tree = (root, label) => {
            add('--- ' + label + ' ---');
            if (!root) { add('(无)'); return; }
            add('root: ' + desc(root) + ' len=' + (root.innerText || '').trim().length);
            let n = 0;
            const w = (el, d) => { if (n > 38 || d > 5) return; for (const ch of el.children) { if (n > 38) break; n++; const leaf = ch.children.length === 0; add('  '.repeat(d) + desc(ch) + ' l=' + (ch.innerText || '').trim().length + (leaf ? ' «' + txt(ch, 18) + '»' : '')); w(ch, d + 1); } };
            w(root, 0);
        };
        tree(lastAI, '最后AI消息');
        tree(lastUser, '最后USER消息');
    });

    // 8. 文件/附件卡片
    safe('FILE', () => {
        sec('8. 文件/附件卡片(含是否有可用 href)');
        const files = [...document.querySelectorAll('[class*="file-item"], [class*="file-name"], [class*="attach"], [class*="report-file"], a[download], [class*="chat-card"]')];
        add('候选: ' + files.length);
        const shown = new Set();
        files.slice(0, 12).forEach(f => {
            const nameEl = f.querySelector && f.querySelector('[class*="file-name"]');
            const name = ((nameEl || f).textContent || '').trim().slice(0, 30);
            const href = (f.getAttribute && (f.getAttribute('href') || f.getAttribute('data-url'))) || '';
            const k = desc(f) + name; if (shown.has(k)) return; shown.add(k);
            add('  ' + desc(f) + ' href=' + (href || '无') + ' «' + name + '»');
        });
    });

    // 9. 滚动容器 & 虚拟列表
    safe('SCROLL', () => {
        sec('9. 滚动容器 & 虚拟列表(排查全量导出)');
        const scrolls = [...document.querySelectorAll('*')].filter(e => { const cs = getComputedStyle(e); return (cs.overflowY === 'auto' || cs.overflowY === 'scroll') && e.scrollHeight > e.clientHeight + 100; }).sort((a, b) => b.scrollHeight - a.scrollHeight).slice(0, 5);
        scrolls.forEach(e => add('  ' + desc(e) + ' scrollH=' + e.scrollHeight + ' clientH=' + e.clientHeight));
        const virt = [...document.querySelectorAll('[class*="virtual"], [class*="v_list"], [class*="ds-virtual"]')].slice(0, 3);
        add('虚拟列表迹象: ' + (virt.length ? virt.map(desc).join(' , ') : '无(或未使用虚拟列表)'));
    });

    const out = L.join('\n');
    console.log(out);
    try { copy(out); } catch (e) {}
    return '✅ 全量诊断已复制到剪贴板，直接粘贴发我即可（共 9 段）';
})();
/* ===================== END DIAGNOSTIC_SNIPPET ===================== */
