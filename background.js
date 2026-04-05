/**
 * @fileoverview 后台脚本 - 处理静默下载、协议跳转与长内容暂存
 * 利用 chrome.downloads API 绕过页面端的用户激活限制
 * 利用 chrome.storage.session 暂存全量对话提取结果
 * @version 0.0.22
 */

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'DOWNLOAD_FILE') {
    handleDownloadFile(message, sendResponse);
  } else if (message.action === 'OPEN_OBSIDIAN') {
    handleOpenObsidian(message, sender, sendResponse);
  } else if (message.action === 'STORE_EXPORT_CONTENT') {
    handleStoreExportContent(message, sendResponse);
  }
  return true;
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

/**
 * 处理长内容暂存请求 - 将全量对话内容存入 chrome.storage.session
 * 并通知 popup（如果已打开）进行 FSSA 写入或降级处理
 * @param {Object} message - 消息对象，包含 content、fileName、vaultName
 * @param {Function} sendResponse - 响应回调
 */
function handleStoreExportContent(message, sendResponse) {
  const { content, fileName, vaultName } = message;
  chrome.storage.session.set({
    pendingExport: { content, fileName, vaultName }
  }, () => {
    // 转发给 popup（如已打开），通知长内容已就绪
    chrome.runtime.sendMessage({
      action: 'EXTRACT_FINISHED_LONG',
      fileName,
      vaultName
    }).catch(() => {
      // popup 未打开时会报错，忽略即可
      // 下次 popup 打开时会检测 pendingExport
    });
  });
  sendResponse({ status: 'stored' });
}
