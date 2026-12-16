/**
 * BOSS直聘候选人标注 - Service Worker
 */

// ==================== 默认配置 ====================
const DEFAULT_CONFIG = {
  targetUniversities: [
    '清华大学', '北京大学', '复旦大学', '上海交通大学',
    '浙江大学', '中国科学技术大学', '南京大学', '哈尔滨工业大学',
    '西安交通大学', '武汉大学', '华中科技大学', '中山大学',
    '同济大学', '北京航空航天大学', '中国人民大学',
  ],
  highlightColor: '#e8f5e9',
  borderColor: '#4caf50',
  badgeText: '目标院校',
  enabled: true,
  requireAllDegrees: true,
  requireGraduation: false,
  graduationKeywords: [],
};

// ==================== 安装时初始化 ====================
chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason === 'install') {
    // 首次安装，写入默认配置
    try {
      await chrome.storage.sync.set({ bossMarkerConfig: DEFAULT_CONFIG });
      console.log('[BOSS标注] 默认配置已初始化');
    } catch (e) {
      console.warn('[BOSS标注] 初始化配置失败', e);
    }
  }
});

// ==================== 消息处理 ====================
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // 转发配置刷新到所有 BOSS直聘 标签页
  if (message.action === 'broadcastRefresh') {
    chrome.tabs.query({ url: '*://*.zhipin.com/*' }, (tabs) => {
      tabs.forEach((tab) => {
        chrome.tabs.sendMessage(tab.id, { action: 'refreshConfig' }).catch(() => {
          // 忽略未注入 content script 的标签页
        });
      });
    });
    sendResponse({ success: true });
  }
});
