/**
 * BOSS直聘候选人标注 - 内容脚本
 * 关键词匹配 + iframe穿透 + 应届生筛选 + 自动滚动标注
 */

(function () {
  'use strict';

  let config = {
    targetUniversities: [],
    highlightColor: '#e8f5e9',
    borderColor: '#4caf50',
    badgeText: '目标候选人',
    enabled: true,
    requireGraduation: false,
    graduationKeywords: [],
  };

  let observer = null;
  let scanTimer = null;
  let highlightedCards = new Set();
  // 诊断计数器
  let gradFilteredCount = 0;
  let noCardFoundCount = 0;
  let dupSkippedCount = 0;
  let gradLeafSkipCount = 0; // 叶子元素含应届生关键词被跳过的数量
  let debugSkipped = []; // 记录跳过原因样本
  let debugHighlighted = []; // 记录被标注卡片的元素信息

  const EXCLUDE_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'IFRAME', 'INPUT', 'TEXTAREA', 'BR', 'HR', 'IMG', 'LINK', 'META', 'HEAD', 'TITLE']);

  // ==================== 初始化 ====================
  async function init() {
    await loadConfig();
    if (!config.enabled || !config.targetUniversities.length) return;

    startObserving();
    scheduleScan(800);
    scheduleScan(2000);
    scheduleScan(4000);
    scheduleScan(8000);
    scheduleScan(15000);
  }

  function scheduleScan(delay) {
    setTimeout(() => {
      if (config.enabled && config.targetUniversities.length) {
        scanAll();
      }
    }, delay);
  }

  // ==================== 配置 ====================
  async function loadConfig() {
    try {
      const result = await chrome.storage.sync.get('bossMarkerConfig');
      if (result.bossMarkerConfig) {
        config = { ...config, ...result.bossMarkerConfig };
      }
    } catch (e) {}
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action === 'diagnose') {
      sendResponse(diagnosePage());
    }
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'sync' && changes.bossMarkerConfig) {
      loadConfig().then(() => {
        clearAllHighlights();
        if (config.enabled && config.targetUniversities.length) scheduleScan(200);
      });
    }
  });

  // ==================== 核心扫描 ====================
  function scanAll() {
    if (!config.enabled) return;
    const unis = config.targetUniversities.filter(u => u && u.trim());
    if (!unis.length) return;

    // 重置诊断计数器
    gradFilteredCount = 0;
    noCardFoundCount = 0;
    dupSkippedCount = 0;
    gradLeafSkipCount = 0;
    debugSkipped = [];
    debugHighlighted = [];

    scanFrame(document, unis);

    // 穿透同源 iframe
    const iframes = document.querySelectorAll('iframe');
    for (const iframe of iframes) {
      try {
        const doc = iframe.contentDocument || iframe.contentWindow?.document;
        if (doc && doc.body) scanFrame(doc, unis);
      } catch (e) {}
    }

    // 将有内容的 frame 的诊断数据写入 storage，供其他 frame 读取
    if ((document.body?.innerText || '').length > 50) {
      saveDiagnoseCache();
    }
  }

  function saveDiagnoseCache() {
    const unis = config.targetUniversities.filter(u => u && u.trim());
    const gradKws = config.graduationKeywords?.filter(k => k && k.trim()) || [];
    const doc = document;

    const info = {
      url: location.href,
      isTop: window === window.top,
      selfElements: doc.body?.getElementsByTagName('*').length || 0,
      selfTextLen: (doc.body?.innerText || '').length,
      configUnis: unis.length,
      requireGrad: config.requireGraduation,
      gradKeywords: gradKws,
      gradFiltered: gradFilteredCount,
      noCardFound: noCardFoundCount,
      dupSkipped: dupSkippedCount,
      gradLeafSkip: gradLeafSkipCount,
      debugSkipped: debugSkipped.slice(0, 10),
      debugHighlighted: debugHighlighted.slice(0, 50),
      totalHits: 0,
      selfUniHits: 0,
      iframes: [],
    };

    // 自身命中
    const uniHits = countUniHits(doc, unis);
    info.selfUniHits = uniHits.length;
    info.totalHits += uniHits.length;

    // iframe 分析
    const iframes = doc.querySelectorAll('iframe');
    for (const iframe of iframes) {
      const fi = { src: iframe.src || '(about:blank/srcdoc)', accessible: false, elements: 0, textLen: 0, uniHits: 0, textPreview: '' };
      try {
        const iframeDoc = iframe.contentDocument;
        if (iframeDoc && iframeDoc.body) {
          fi.accessible = true;
          fi.elements = iframeDoc.body.getElementsByTagName('*').length;
          fi.textLen = (iframeDoc.body.innerText || '').length;
          fi.textPreview = (iframeDoc.body.innerText || '').substring(0, 100);
          fi.uniHits = countUniHits(iframeDoc, unis).length;
          info.totalHits += fi.uniHits;
        }
      } catch (e) {}
      info.iframes.push(fi);
    }

    if (info.requireGrad && gradKws.length) {
      const fullText = doc.body?.innerText || '';
      info.gradKeywordsFound = gradKws.filter(kw => fullText.includes(kw));
    }

    chrome.storage.session.set({ diagnoseCache: info });
  }

  function scanFrame(doc, unis) {
    if (!doc || !doc.body) return;

    // 第一步：找到所有包含目标院校的叶子元素
    const uniHits = [];
    const allEls = doc.body.getElementsByTagName('*');
    for (const el of allEls) {
      if (EXCLUDE_TAGS.has(el.tagName)) continue;
      if (el.classList.contains('boss-marker-badge')) continue;
      if (el.classList.contains('boss-marker-highlight')) continue;
      if (el.children.length > 3) continue;

      const text = el.textContent?.trim() || '';
      if (text.length < 2 || text.length > 200) continue;

      // 如果元素包含应届生关键词，跳过（属于左卡片，不标注）
      if (config.requireGraduation && config.graduationKeywords.length) {
        const gradKws = config.graduationKeywords.filter(k => k && k.trim());
        if (gradKws.some(kw => text.includes(kw))) {
          gradLeafSkipCount++;
          if (debugSkipped.length < 15) {
            debugSkipped.push({
              reason: 'gradLeaf',
              hitText: text.substring(0, 50),
              hitTag: el.tagName,
              matchedGrad: gradKws.find(kw => text.includes(kw)),
            });
          }
          continue;
        }
      }

      for (const uni of unis) {
        if (text.includes(uni)) {
          uniHits.push(el);
          break;
        }
      }
    }

    // 第二步：按卡片去重
    const cards = new Set();
    for (const el of uniHits) {
      const card = findCardContainer(el);
      if (!card) {
        noCardFoundCount++;
        if (debugSkipped.length < 10) {
          debugSkipped.push({
            reason: 'noCard',
            hitText: el.textContent?.trim().substring(0, 40),
            hitTag: el.tagName,
            hitCls: el.className?.substring(0, 40),
          });
        }
        continue;
      }

      // 验证卡片是否为教育经历（含年份 + 学历层次），排除"优势"/"项目"等非教育字段
      if (!isEducationCard(card)) {
        if (debugSkipped.length < 15) {
          debugSkipped.push({
            reason: 'notEdu',
            hitText: el.textContent?.trim().substring(0, 40),
            cardW: Math.round(card.getBoundingClientRect().width),
            cardH: Math.round(card.getBoundingClientRect().height),
            cardText: (card.textContent || '').substring(0, 80),
          });
        }
        continue;
      }

      // 去重：检查是否与已处理的卡片相同或包含关系
      if (isSameCard(card, cards)) { dupSkippedCount++; continue; }
      if (isSameCard(card, highlightedCards)) { dupSkippedCount++; continue; }

      // 应届生筛选
      if (config.requireGraduation && config.graduationKeywords.length) {
        const gradKeywords = config.graduationKeywords.filter(k => k && k.trim());
        if (gradKeywords.length) {
          // 先查卡片本身，再查父容器（如果父容器子元素不多，说明是卡片外层）
          let scopeText = card.textContent || '';
          const parent = card.parentElement;
          if (parent && parent.children.length >= 2 && parent.children.length <= 8) {
            scopeText = parent.textContent || '';
          }
          const hasGrad = gradKeywords.some(kw => scopeText.includes(kw));
          if (!hasGrad) {
            gradFilteredCount++;
            if (debugSkipped.length < 10) {
              debugSkipped.push({
                reason: 'noGrad',
                hitText: el.textContent?.trim().substring(0, 40),
                cardW: Math.round(card.getBoundingClientRect().width),
                cardH: Math.round(card.getBoundingClientRect().height),
                parentChildren: parent ? parent.children.length : 0,
                cardTextPreview: scopeText.substring(0, 120),
              });
            }
            continue;
          }
        }
      }

      cards.add(card);
      highlightedCards.add(card);

      // 记录被标注的卡片元素信息
      const rect = card.getBoundingClientRect();
      const parent = card.parentElement;
      debugHighlighted.push({
        idx: debugHighlighted.length + 1,
        hitText: el.textContent?.trim().substring(0, 50),
        cardTag: card.tagName,
        cardCls: (card.className?.toString() || '').substring(0, 40),
        cardW: Math.round(rect.width),
        cardH: Math.round(rect.height),
        cardX: Math.round(rect.x),
        cardY: Math.round(rect.y),
        parentTag: parent?.tagName || '',
        parentChildren: parent?.children.length || 0,
        cardText: (card.textContent || '').substring(0, 80),
      });

      applyHighlight(card);
    }
  }

  /** 检查 card 是否与集合中任一元素相同或互为父子关系 */
  function isSameCard(card, cardSet) {
    if (cardSet.has(card)) return true;
    // 检查包含关系：同一候选人卡片可能被 findCardContainer 识别为不同层级的元素
    for (const c of cardSet) {
      if (c.contains(card) || card.contains(c)) return true;
      // 检查兄弟关系：同一候选人的左右卡片可能是兄弟节点
      if (c.parentElement === card.parentElement && c.parentElement) {
        const siblings = Array.from(c.parentElement.children);
        const idxA = siblings.indexOf(c);
        const idxB = siblings.indexOf(card);
        if (Math.abs(idxA - idxB) <= 3) return true;
      }
    }
    return false;
  }

  /** 验证卡片是否为教育经历：需同时包含年份数字和学历关键字 */
  function isEducationCard(card) {
    const text = card.textContent || '';
    const hasYear = /\d{4}/.test(text);
    const hasDegree = /本科|硕士|博士|大专|学士/.test(text);
    return hasYear && hasDegree;
  }

  function findCardContainer(el) {
    // 向上查找，返回最外层满足尺寸条件的容器
    let best = null;
    let current = el;
    for (let i = 0; i < 15 && current && current !== document.body; i++) {
      const rect = current.getBoundingClientRect();
      if (rect.width >= 200 && rect.height >= 60 && rect.width <= 900) {
        const parent = current.parentElement;
        if (parent && parent.children.length >= 2) {
          best = current;
        }
      }
      current = current.parentElement;
    }
    return best;
  }

  function isAlreadyHighlighted(el) {
    if (el.classList.contains('boss-marker-highlight')) return true;
    if (highlightedCards.has(el)) return true;
    // 检查祖先
    let p = el.parentElement;
    while (p && p !== document.body) {
      if (p.classList.contains('boss-marker-highlight') || highlightedCards.has(p)) return true;
      p = p.parentElement;
    }
    // 检查后代
    if (el.querySelector('.boss-marker-highlight')) return true;
    return false;
  }

  // ==================== 高亮 ====================
  function applyHighlight(card) {
    // 高亮卡片及其兄弟元素的父容器（整个候选人为一个框）
    const parent = card.parentElement;
    if (parent && parent.children.length >= 2 && parent.children.length <= 10) {
      parent.classList.add('boss-marker-highlight');
      addHighlightStyle(parent);
      highlightedCards.add(parent);
    } else {
      // 没有合适的父容器，只高亮自身
      card.classList.add('boss-marker-highlight');
      addHighlightStyle(card);
    }

    // 角标：右上角（放在卡片自身而不是父容器上）
    const existing = card.querySelector('.boss-marker-badge');
    if (existing) existing.remove();

    const badge = document.createElement('div');
    badge.className = 'boss-marker-badge';
    badge.textContent = config.badgeText;
    badge.style.cssText =
      'position:absolute;top:6px;right:6px;background:rgba(76,175,80,0.85);' +
      'color:#fff;font-size:11px;padding:2px 8px;border-radius:3px;' +
      'z-index:9999;pointer-events:none;font-weight:500;';
    card.appendChild(badge);
  }

  function addHighlightStyle(el) {
    if (getComputedStyle(el).position === 'static') {
      el.style.position = 'relative';
    }
  }

  function clearAllHighlights() {
    const clearInDoc = (doc) => {
      doc.querySelectorAll('.boss-marker-highlight').forEach(card => {
        card.classList.remove('boss-marker-highlight');
        const b = card.querySelector('.boss-marker-badge');
        if (b) b.remove();
      });
    };
    clearInDoc(document);
    document.querySelectorAll('iframe').forEach(iframe => {
      try {
        const doc = iframe.contentDocument;
        if (doc) clearInDoc(doc);
      } catch (e) {}
    });
    highlightedCards.clear();
  }

  // ==================== 诊断 ====================
  function diagnosePage(optDoc) {
    const doc = optDoc || document;
    const unis = config.targetUniversities.filter(u => u && u.trim());
    const gradKws = config.graduationKeywords?.filter(k => k && k.trim()) || [];

    const info = {
      url: location.href,
      isTop: window === window.top,
      selfElements: doc.body?.getElementsByTagName('*').length || 0,
      selfTextLen: (doc.body?.innerText || '').length,
      configUnis: unis.length,
      requireGrad: config.requireGraduation,
      gradKeywords: gradKws,
      gradFiltered: gradFilteredCount,
      noCardFound: noCardFoundCount,
      dupSkipped: dupSkippedCount,
      gradLeafSkip: gradLeafSkipCount,
      debugSkipped: debugSkipped.slice(0, 10),
      debugHighlighted: debugHighlighted.slice(0, 20),
      iframes: [],
      totalHits: 0,
      crossOriginCount: 0,
    };

    // 自身命中
    const uniHits = countUniHits(doc, unis);
    info.selfUniHits = uniHits.length;
    info.totalHits += uniHits.length;

    // iframe 分析
    const iframes = doc.querySelectorAll('iframe');
    for (const iframe of iframes) {
      const fi = {
        src: iframe.src || '(about:blank/srcdoc)',
        accessible: false,
        elements: 0,
        textLen: 0,
        uniHits: 0,
        textPreview: '',
      };
      try {
        const iframeDoc = iframe.contentDocument || iframe.contentWindow?.document;
        if (iframeDoc && iframeDoc.body) {
          fi.accessible = true;
          fi.elements = iframeDoc.body.getElementsByTagName('*').length;
          fi.textLen = (iframeDoc.body.innerText || '').length;
          fi.textPreview = (iframeDoc.body.innerText || '').substring(0, 100);
          const hits = countUniHits(iframeDoc, unis);
          fi.uniHits = hits.length;
          info.totalHits += hits.length;
        } else {
          fi.crossOrigin = true;
          info.crossOriginCount++;
        }
      } catch (e) {
        fi.crossOrigin = true;
        info.crossOriginCount++;
      }
      info.iframes.push(fi);
    }

    // 检查页面文本中是否包含应届生关键词
    if (info.requireGrad && gradKws.length) {
      const fullText = doc.body?.innerText || '';
      info.gradKeywordsFound = gradKws.filter(kw => fullText.includes(kw));
    }

    return info;
  }

  function countUniHits(doc, unis) {
    const hits = [];
    if (!doc || !doc.body || !unis.length) return hits;
    const allEls = doc.body.getElementsByTagName('*');
    for (const el of allEls) {
      if (EXCLUDE_TAGS.has(el.tagName)) continue;
      if (el.children.length > 3) continue;
      const text = el.textContent?.trim() || '';
      if (text.length < 2 || text.length > 200) continue;
      for (const uni of unis) {
        if (text.includes(uni)) {
          hits.push({ tag: el.tagName, text: text.substring(0, 50) });
          break;
        }
      }
    }
    return hits;
  }

  // ==================== MutationObserver ====================
  function startObserving() {
    if (observer) return;
    observer = new MutationObserver(() => {
      if (scanTimer) clearTimeout(scanTimer);
      scanTimer = setTimeout(() => {
        if (config.enabled && config.targetUniversities.length) {
          scanAll();
        }
      }, 300);
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  // ==================== 启动 ====================
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
