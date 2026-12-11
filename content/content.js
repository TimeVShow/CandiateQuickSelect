/**
 * BOSS直聘候选人标注 - 内容脚本
 * 关键词匹配 + 学历条件 + iframe穿透 + 应届生筛选 + 自动滚动标注
 */

(function () {
  'use strict';

  let config = {
    targetUniversities: [],
    highlightColor: '#e8f5e9',
    borderColor: '#4caf50',
    badgeText: '目标候选人',
    enabled: true,
    requireAllDegrees: true,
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
  let degreeFilteredCount = 0; // 因学历条件不满足而未标注的候选人数
  let debugCandidates = []; // 记录各候选人的学历判定样本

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
    degreeFilteredCount = 0;
    debugCandidates = [];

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
      ...eduDiagnoseInfo(),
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

    // 第二步：按候选人应用学历条件（任一命中模式下不做过滤）
    const visibleHits = filterByEduRule(uniHits, unis);

    // 第三步：按卡片去重
    const cards = new Set();
    for (const el of visibleHits) {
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
      // "全部命中"模式下已按识别出的教育经历判断过，不再要求学历层次：
      // 候选人没有填写学历的教育经历（如只显示学校和专业的）也要能标注
      if (!isAllMode() && !isEducationCard(card)) {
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

  // ==================== 学历条件 ====================
  // 任一命中：只要有一段教育经历来自目标院校就标注
  // 全部命中：卡片上的每一段教育经历都来自目标院校才标注；只有一段的，这一段来自目标院校即可

  // 学历关键字 → 学历层次（只用于识别教育经历和诊断说明，不参与判断）
  const EDU_LEVELS = [
    ['doctor', /博士(?![生后])/], // 排除"博士生""博士后"
    ['master', /硕士(?!生)|硕士研究生|MBA/i], // 排除"硕士生导师"；MBA、EMBA 按硕士算
    ['bachelor', /本科(?!生)|学士/], // 排除"本科生"
    ['junior', /大专/],
  ];
  const EDU_LEVEL_LABEL = { bachelor: '本科', master: '硕士', doctor: '博士', junior: '大专' };

  // 教育经历的时间段，如 2024 - 2027、2026.03 – 2026.06、2024 - 至今
  const EDU_YEAR = String.raw`\d{4}(?:\s*[年./]\s*\d{1,2}\s*月?)?\s*年?`;
  const EDU_PERIOD_RE = new RegExp(String.raw`${EDU_YEAR}\s*[-－–—~～至到]{1,2}\s*(?:${EDU_YEAR}|至今|现在|今)`, 'g');
  // 学校名称里常见的字样
  const SCHOOL_RE = /大学|学院|学校|研究所|研究院|党校|科学院|社科院|中学|中专|技校|职校|university|college|institute|school/i;
  // 教育经历区块的类名，如 edu-exps
  const EDU_SECTION_RE = /(^|[^a-z])(edu|education)(?![a-z])/i;
  // 句子式的标点（专业名称里可能出现半角逗号，不算）
  const SENTENCE_PUNCT_RE = /[，。；：！？;:!?]/;

  function isAllMode() {
    return config.requireAllDegrees !== false;
  }

  /**
   * 按候选人应用学历条件，返回需要继续处理的命中元素
   * "全部命中"模式下，把命中元素按高亮框归到各自的候选人，只保留每一段教育经历都来自目标院校的候选人
   */
  function filterByEduRule(uniHits, unis) {
    if (!isAllMode()) return uniHits;

    // 高亮框相同或互相包含的命中元素属于同一候选人
    const groups = [];
    for (const el of uniHits) {
      const card = findCardContainer(el);
      // 找不到卡片的，留给后续流程按原逻辑跳过并计数
      if (!card) continue;

      const frame = frameOf(card);
      let group = groups.find(g => g.frame === frame || g.frame.contains(frame) || frame.contains(g.frame));
      if (!group) {
        group = { frame, leaves: [] };
        groups.push(group);
      }
      if (frame.contains(group.frame)) group.frame = frame;
      group.leaves.push(el);
    }

    const removed = new Set();
    for (const group of groups) {
      const entries = collectEduEntries(group.frame, unis);
      const others = entries.filter(e => !e.isTarget);
      const ok = entries.length > 0 && others.length === 0;

      if (debugCandidates.length < 20) {
        let reason = '';
        if (!entries.length) {
          reason = '未识别到学历条目';
        } else if (!ok) {
          reason = `非目标院校：${others.map(e => `${e.label} ${describeEntry(e)}`).join('；')}`;
        }
        debugCandidates.push({
          ok,
          reason,
          entries: entries.map(e => `${e.isTarget ? '√' : '×'} ${e.label} ${
            e.isTarget ? unis.filter(uni => e.text.includes(uni)).join('/') : describeEntry(e)
          }`),
        });
      }

      if (ok) continue;

      group.leaves.forEach(el => removed.add(el));
      degreeFilteredCount++;
    }

    return uniHits.filter(el => !removed.has(el));
  }

  /** 诊断用：教育经历的文字，不含时间段和行首的图标 */
  function describeEntry(entry) {
    return entry.text
      .replace(EDU_PERIOD_RE, '')
      .replace(/^[^\p{L}\p{N}]+/u, '')
      .replace(/\s*·\s*/g, '·')
      .replace(/[\s·|•,，]+$/g, '')
      .substring(0, 30);
  }

  /**
   * 元素的文字内容，不含插件插入的角标
   * 页面常用没有文字的空元素画出分隔符（如时间之间的"-"、学校与专业之间的"·"），文字里并没有这些符号；
   * 这里按空元素的形状把它们还原成分隔符，"2024 2027"才能按"2024-2027"识别出时间段
   */
  function textWithoutBadge(el) {
    let text = '';
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        text += node.nodeValue;
      } else if (node.nodeType === Node.ELEMENT_NODE && !node.classList.contains('boss-marker-badge')) {
        text += node.textContent ? textWithoutBadge(node) : separatorOf(node);
      }
    }
    return text;
  }

  /** 没有文字的行内小色块按形状还原成的分隔符：扁的按"-"、竖长的按"|"、接近方形的按"·" */
  function separatorOf(el) {
    if (EXCLUDE_TAGS.has(el.tagName)) return '';
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return '';
    if (!getComputedStyle(el).display.startsWith('inline')) return '';
    return rect.width >= rect.height * 3 ? '-' : rect.height >= rect.width * 3 ? '|' : '·';
  }

  /** 元素是否位于教育经历区块内：从元素向上找到 region 为止（含 region），看有没有类名含 edu、education 的容器 */
  function inEduSection(el, region) {
    for (let cur = el; cur; cur = cur.parentElement) {
      if (typeof cur.className === 'string' && EDU_SECTION_RE.test(cur.className)) return true;
      if (cur === region) break;
    }
    return false;
  }

  /**
   * 元素若是一条教育经历（时间段 + 学校等），返回其解析结果
   * 教育经历区块内的条目只要求有时间段，候选人没有填写学历层次的也能识别；
   * 区块外的条目还要求有学历层次和学校名称，避免把"优势"等文字当成教育经历
   */
  function parseEduEntry(el, unis, region) {
    const text = textWithoutBadge(el).replace(/\s+/g, ' ').trim();
    if (!text || text.length > 120) return null;

    // 一条教育经历只有一个时间段；时间段更多说明包含了多条经历，没有时间段说明不是教育经历
    const periods = text.match(EDU_PERIOD_RE);
    if (!periods || periods.length !== 1) return null;
    // 只有时间段的（如单独显示时间的元素）不是教育经历
    if (!/\p{L}/u.test(text.replace(EDU_PERIOD_RE, ''))) return null;

    const inEdu = inEduSection(el, region);
    // 区块外句子式的文字（如"优势"一栏的介绍）不是教育经历
    if (!inEdu && SENTENCE_PUNCT_RE.test(text)) return null;

    const levels = EDU_LEVELS.filter(([, re]) => re.test(text));
    const isTarget = unis.some(uni => text.includes(uni));
    if (!inEdu) {
      // 区块外的条目要有学历层次；学校名称里要有常见的学校字样，
      // 目标院校的名称可能不含这些字样，所以命中目标院校的也算
      if (!levels.length) return null;
      if (!isTarget && !SCHOOL_RE.test(text)) return null;
    }

    return {
      el,
      text,
      label: levels.map(([name]) => EDU_LEVEL_LABEL[name]).join('+') || '学历',
      isTarget,
    };
  }

  /**
   * 收集区域内的全部教育经历（不是目标院校的也保留，用于判断和诊断）
   */
  function collectEduEntries(region, unis) {
    const entries = [];
    for (const el of region.querySelectorAll('*')) {
      if (EXCLUDE_TAGS.has(el.tagName) || el.classList.contains('boss-marker-badge')) continue;
      const entry = parseEduEntry(el, unis, region);
      if (entry) entries.push(entry);
    }

    // 只保留最内层的元素
    const innermost = entries.filter(a => !entries.some(b => b !== a && a.el.contains(b.el)));

    // 学校名称可能和"时间 + 学历层次"分在同一条经历的不同元素里：
    // 向外扩展到仍然只是一条经历的最外层元素，让学校名称和学历层次落在同一条里
    return innermost.map(marker => {
      let entry = marker;
      for (let el = marker.el; el !== region; ) {
        // 教育经历区块内的条目不向外合并，避免把区块外的文字（如工作经历）并进来
        if (typeof el.className === 'string' && EDU_SECTION_RE.test(el.className)) break;
        const parent = el.parentElement;
        if (!parent || !region.contains(parent)) break;
        const merged = parseEduEntry(parent, unis, region);
        // 合并进来的内容过多，说明已经超出这一条经历的范围
        if (!merged || merged.text.length > entry.text.length + 40) break;
        entry = merged;
        el = parent;
      }
      return entry;
    });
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
  /** 高亮框：卡片及其兄弟元素所在的父容器（整个候选人为一个框）；没有合适的父容器时为卡片自身 */
  function frameOf(card) {
    const parent = card.parentElement;
    if (parent && parent.children.length >= 2 && parent.children.length <= 10) return parent;
    return card;
  }

  function applyHighlight(card) {
    const frame = frameOf(card);
    frame.classList.add('boss-marker-highlight');
    addHighlightStyle(frame);
    highlightedCards.add(frame);

    // 角标：右上角（放在卡片自身而不是父容器上）
    const existing = card.querySelector('.boss-marker-badge');
    if (existing) existing.remove();

    // 角标的层级为 9：高于卡片内部的小图标（页面上最高为 9），低于页面的下拉菜单、弹窗和遮罩（从 10 起，对话框遮罩为 1002）。
    // 这样页面盖上一层遮罩时，角标会和高亮框一起变暗，不会一直浮在遮罩上面。
    const badge = document.createElement('div');
    badge.className = 'boss-marker-badge';
    badge.textContent = config.badgeText;
    badge.style.cssText =
      'position:absolute;top:6px;right:6px;background:rgba(76,175,80,0.85);' +
      'color:#fff;font-size:11px;padding:2px 8px;border-radius:3px;' +
      'z-index:9;pointer-events:none;font-weight:500;';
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
  /** 学历条件的诊断信息 */
  function eduDiagnoseInfo() {
    return {
      allDegreesMode: isAllMode(),
      degreeFiltered: degreeFilteredCount,
      debugCandidates: debugCandidates.slice(0, 20),
    };
  }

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
      ...eduDiagnoseInfo(),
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
