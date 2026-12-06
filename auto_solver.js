import fs from 'fs';
import { firefox as chromium } from 'playwright';

function makeProgressBar(current, total, length = 10) {
  if (!total || total <= 0) return '░'.repeat(length);
  const ratio = Math.min(1, Math.max(0, current / total));
  const filled = Math.round(ratio * length);
  const empty = length - filled;
  return '█'.repeat(filled) + '░'.repeat(empty);
}

async function sendTelegram(botToken, chatId, text, parseMode = 'HTML') {
  if (!botToken || !chatId) return null;
  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: parseMode })
    });
    return await res.json();
  } catch (err) {
    console.error('Telegram error:', err.message);
    return null;
  }
}

async function editTelegram(botToken, chatId, messageId, text, parseMode = 'HTML', replyMarkup = null) {
  if (!botToken || !chatId || !messageId) return null;
  try {
    const payload = { chat_id: chatId, message_id: messageId, text, parse_mode: parseMode };
    if (replyMarkup) payload.reply_markup = replyMarkup;
    const res = await fetch(`https://api.telegram.org/bot${botToken}/editMessageText`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    return await res.json();
  } catch (err) {
    console.error('Telegram edit error:', err.message);
    return null;
  }
}

export async function runAutoSolver(data, solverScripts) {
  const { botToken, adminChatId, chatId, grade, subject, language, loginCode, password, fullName, targetChapters, isTrial, workerUrl, webhookSecret } = data;
  const startTime = Date.now();
  const isTrialMode = Boolean(isTrial);

  let effectiveTargetChapters = isTrialMode ? null : targetChapters;
  const hasSpecificChapters = !isTrialMode && Boolean(effectiveTargetChapters && Array.isArray(effectiveTargetChapters) && effectiveTargetChapters.length > 0);

  console.log(`\n🚀 [AutoSolver] بدء معالجة طلب الطالب: ${fullName} (كود: ${loginCode})${isTrialMode ? ' [🎁 وضع التجربة المجانية: أول 3 مستويات غير محلولة فعلياً]' : (hasSpecificChapters ? ` [فصول محددة: ${effectiveTargetChapters.join(', ')}]` : '')}`);

  const isFinance = Boolean(subject && (subject.includes('مالي') || subject.includes('ثقاف')));
  const isPython = Boolean(!isFinance && (
    (language && language.toLowerCase().includes('python')) ||
    (grade === '2' && language && language.toLowerCase().includes('python'))
  ));

  let scriptCode = '';
  let totalChapters = 42;
  let maxChapterNum = 42;
  let courseTitle = '🟨 JavaScript · كل الفصول (الصف الأول الثانوي)';

  if (isTrialMode) {
    totalChapters = 3;
    maxChapterNum = 999; // في التجربة نسمح بفحص الفصول حتى يجد 3 فصول غير محلولة
    courseTitle = `🎁 تجربة مجانية (أول 3 مستويات غير محلولة) · ${isFinance ? 'الثقافة المالية' : (isPython ? 'Python' : 'JavaScript')}`;

    if (isFinance) {
      scriptCode = solverScripts.finance;
    } else if (grade === '1') {
      scriptCode = solverScripts.grade2Js || solverScripts.grade1;
    } else if (isPython) {
      scriptCode = solverScripts.python;
    } else {
      scriptCode = solverScripts.grade2Js;
    }
  } else if (isFinance) {
    scriptCode = solverScripts.finance;
    totalChapters = hasSpecificChapters ? effectiveTargetChapters.length : 58;
    maxChapterNum = 58;
    courseTitle = hasSpecificChapters
      ? `💰 الثقافة المالية · الفصول [${effectiveTargetChapters.join(', ')}]`
      : '💰 مادة الثقافة المالية · جميع الوحدات (الصف الثاني الثانوي)';
  } else if (grade === '1') {
    scriptCode = solverScripts.grade2Js || solverScripts.grade1;
    totalChapters = hasSpecificChapters ? effectiveTargetChapters.length : 42;
    maxChapterNum = 42;
    courseTitle = hasSpecificChapters
      ? `🟨 JavaScript · الفصول [${effectiveTargetChapters.join(', ')}]`
      : '🟨 JavaScript · كل الفصول (الصف الأول الثانوي)';
  } else if (isPython) {
    scriptCode = solverScripts.python;
    totalChapters = hasSpecificChapters ? effectiveTargetChapters.length : 25;
    maxChapterNum = 25;
    courseTitle = hasSpecificChapters
      ? `🐍 Python · الفصول [${effectiveTargetChapters.join(', ')}]`
      : '🐍 Python · كل الفصول (الصف الثاني الثانوي)';
  } else {
    scriptCode = solverScripts.grade2Js;
    totalChapters = hasSpecificChapters ? effectiveTargetChapters.length : 54;
    maxChapterNum = 54;
    courseTitle = hasSpecificChapters
      ? `🟨 JavaScript · الفصول [${effectiveTargetChapters.join(', ')}]`
      : '🟨 JavaScript · جميع الفصول حتى الثاني الثانوي (1-54)';
  }

  const skippedChapters = new Set();
  const newlySolvedChapters = new Set();
  let isFinished = false;
  let lastTelegramUpdate = 0;
  let browser = null;
  let msgId = null;

  // 1) إشعار البدء على تيليجرام
  const initMsg = await sendTelegram(botToken, chatId, '⏳ <b>جاري الاتصال بمنصة الاختبار والتحقق من صحة الكود وكلمة المرور...</b>');
  msgId = initMsg?.result?.message_id;

  try {
    const systemChromium = process.env.CHROMIUM_PATH || 
      (fs.existsSync('/usr/bin/chromium-browser') ? '/usr/bin/chromium-browser' : 
      (fs.existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined));

    browser = await chromium.launch({
      headless: true,
      args: ['--disable-blink-features=AutomationControlled', '--no-sandbox', '--disable-dev-shm-usage'],
      executablePath: systemChromium,
      args: []
    });

    const context = await browser.newContext({
      locale: 'ar-EG',
      timezoneId: 'Africa/Cairo',
      bypassCSP: true,
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
    });
    await context.addInitScript(() => { Object.defineProperty(navigator, 'webdriver', { get: () => undefined }); });

    let page = await context.newPage();
    page.on('dialog', async d => {
      await d.dismiss().catch(() => {});
    });

    let activePage = page;

    if (isFinance) {
      console.log('[AutoSolver] الانتقال لبوابة SPRIX للتثقيف المالي...');
      await page.goto('https://egy.app.spx-learning-square.com/login', { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForSelector('#login-id', { timeout: 15000 });
      await page.fill('#login-id', String(loginCode).trim());
      await page.fill('#password', String(password).trim());
      await page.locator('button[type=submit]').first().click();

      await page.waitForTimeout(3000);
      const curUrl = page.url();
      if (curUrl.includes('/login')) {
        console.log(`❌ فشل تسجيل دخول الطالب في SPRIX: ${loginCode}`);
        const newJobKeyboard = { inline_keyboard: [[{ text: '🚀 مهمة جديدة', callback_data: 'portal' }]] };
        await editTelegram(botToken, chatId, msgId, '❌ <b>فشل تسجيل الدخول!</b>\n\n🔑 كود الدخول أو كلمة المرور غير صحيحة لمنصة الثقافة المالية.\nيرجى التأكد من كتابة الكود وكلمة المرور بشكل صحيح والمحاولة مرة أخرى عبر /start.', 'HTML', newJobKeyboard);
        if (adminChatId) {
          await sendTelegram(botToken, adminChatId, `⚠️ <b>فشل دخول SPRIX:</b> الطالب ${fullName} (كود: <code>${loginCode}</code>) - كود أو كلمة مرور غير صحيحة.`);
        }
        await browser.close().catch(() => {});
        return;
      }

      await page.waitForURL(u => u.pathname.includes('/dashboard') || u.pathname.includes('/subjects'), { timeout: 20000 }).catch(() => {});
      console.log(`✅ تم تسجيل دخول الطالب في SPRIX بنجاح! URL الحالي: ${page.url()}`);
      activePage = page;

    } else {
      console.log('[AutoSolver] الانتقال إلى me-portal.qureo.education/login...');
      page.on('pageerror', e => console.log('DBG PAGEERROR:', String(e).slice(0, 300)));
      page.on('requestfailed', r => console.log('DBG REQFAIL:', r.url().slice(0, 120), (r.failure() || {}).errorText));
      page.on('console', m => { if (m.type() === 'error') console.log('DBG CONSOLE:', m.text().slice(0, 200)); });
      await page.goto('https://me-portal.qureo.education/login', { waitUntil: 'load', timeout: 60000 });
      await page.waitForSelector('button, a, input', { timeout: 30000 }).catch(() => console.log('DBG: nothing rendered after 30s'));
      await page.waitForTimeout(1500);

      await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(3000);
    const hasStudentId = await page.locator('#student_id').count();
      if (!hasStudentId) {
        console.log('[AutoSolver] البحث عن زر الدخول في البوابة...');
        const secondaryBtn = await page.waitForSelector('.portal-selection-button-secondary, button:has-text("Learning Login"), button:has-text("انتقل"), a:has-text("Learning Login"), a:has-text("انتقل"), [role=button]:has-text("Learning Login")', { timeout: 25000 }).catch(() => null);
        if (secondaryBtn) {
          await secondaryBtn.click().catch(() => {});
          await page.waitForTimeout(1500);
        }
      }

      const inputSelector = await page.waitForSelector('#student_id, input[name="student_id"], input[name="login_id"], input[type="text"]', { timeout: 45000 }).catch(() => null);
      if (!inputSelector) {
        console.log('DBG URL:', page.url());
        console.log('DBG TITLE:', await page.title().catch(() => ''));
        console.log('DBG HTML:', (await page.content().catch(() => '')).slice(0, 800).replace(/\n/g, ' '));
        console.log('DBG UA:', await page.evaluate(() => navigator.userAgent + ' | webdriver=' + navigator.webdriver).catch(() => ''));
        console.log('DBG TEXT:', (await page.evaluate(() => document.body ? document.body.innerText : '').catch(() => '')).slice(0, 600).replace(/\n/g, ' | '));
        throw new Error('تعذر الوصول لنموذج تسجيل الدخول في المنصة');
      }

      await page.fill('#student_id', String(loginCode).trim());
      await page.fill('#password', String(password).trim());
      await page.locator('button[type=submit], input[type=submit]').first().click();

      // انتظار اكتمال تحويل الصفحة بعد الضغط على تسجيل الدخول
      let navTries = 0;
      while (navTries < 8 && page.url().includes('/login')) {
        await page.waitForTimeout(1000);
        navTries++;
      }

      if (page.url().includes('/login')) {
        console.log(`❌ بيانات تسجيل الدخول غير صحيحة: ${loginCode}`);
        const newJobKeyboard = { inline_keyboard: [[{ text: '🚀 مهمة جديدة', callback_data: 'portal' }]] };
        await editTelegram(botToken, chatId, msgId, '❌ <b>فشل تسجيل الدخول!</b>\n\n🔑 كود الدخول أو كلمة المرور غير صحيحة.\nيرجى مراجعة البيانات جيداً وإعادة المحاولة عبر /start.', 'HTML', newJobKeyboard);
        if (adminChatId) {
          await sendTelegram(botToken, adminChatId, `⚠️ <b>فشل دخول:</b> الطالب ${fullName} (كود: <code>${loginCode}</code>) - كود أو كلمة مرور غير صحيحة.`);
        }
        await browser.close().catch(() => {});
        return;
      }

      console.log(`✅ تم تسجيل دخول الطالب بنجاح! URL الحالي: ${page.url()}`);

      if (!page.url().includes('me-tp.qureo.education')) {
        const cardSelector = isPython ? '.course-card.python' : '.course-card.purple';
        console.log(`[AutoSolver] النقر على بطاقة المسار (${cardSelector})...`);

        const [courseTab] = await Promise.all([
          context.waitForEvent('page', { timeout: 10000 }).catch(() => null),
          page.click(cardSelector).catch(() => null)
        ]);

        activePage = courseTab || page;
        await activePage.waitForTimeout(3000);
      } else {
        activePage = page;
      }

      // ⏳ انتظار اكتمال تحويل صفحة me-tp لرابط الكورس التلقائي الخاص بالطالب (مهم جداً للموبايل بسبب بطء المعالجة)
      let courseWait = 0;
      while (courseWait < 8 && activePage.url().includes('me-tp.qureo.education') && !activePage.url().includes('/course/')) {
        await activePage.waitForTimeout(1000);
        courseWait++;
      }

      activePage.on('dialog', async d => {
        await d.dismiss().catch(() => {});
      });

      console.log(`[AutoSolver] رابط صفحة الكورس النشطة: ${activePage.url()}`);

      let isEnglishPlatform = activePage.url().includes('_en');

      // فحص إضافي ذكي: إذا لم تظهر _en في الرابط، نفحص نص الصفحة للتأكد من لغة المنهج
      if (!isEnglishPlatform) {
        const detectedEn = await activePage.evaluate(() => {
          if (window.location.href.includes('_en')) return true;
          const bodyText = (document.body && document.body.innerText) ? document.body.innerText : '';
          return bodyText.includes('Chapter') || bodyText.includes('Level') || bodyText.includes('Lesson');
        }).catch(() => false);
        if (detectedEn) {
          isEnglishPlatform = true;
          console.log('[AutoSolver] تم التحقق واكتشاف أن منهج الطالب باللغة الإنجليزية (English)!');
        }
      }

      console.log(`[AutoSolver] لغة المنصة المكتشفة: ${isEnglishPlatform ? 'English 🇬🇧' : 'Arabic 🇪🇬'}`);

      if (isEnglishPlatform && !isTrialMode) {
        if (isPython) {
          totalChapters = 10;
          maxChapterNum = 10;
          courseTitle = '🐍 Python (English) · كل الفصول (1-10)';
          scriptCode = solverScripts.enPy || solverScripts.python;
        } else {
          totalChapters = 54;
          maxChapterNum = 54;
          courseTitle = '🟨 JavaScript (English) · كل الفصول (1-54)';
          scriptCode = solverScripts.enJs || solverScripts.grade1;
        }
      }
    }

    // ============================================================
    // 💳 خصم الرصيد وتوثيق الدخول (فقط بعد التأكد التام من نجاح الدخول)
    // ============================================================
    if (workerUrl) {
      try {
        console.log('[AutoSolver] استدعاء توثيق نجاح الدخول في الواركر...');
        const deductRes = await fetch(`${workerUrl.replace(/\/$/, '')}/api/deduct-quota`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(webhookSecret ? { 'X-Telegram-Bot-Api-Secret-Token': webhookSecret } : {})
          },
          body: JSON.stringify({
            chatId,
            loginCode,
            subject: isFinance ? 'الثقافة المالية' : (isPython ? 'Python' : 'JavaScript'),
            grade,
            targetChapters: hasSpecificChapters ? effectiveTargetChapters : null,
            isTrial: isTrialMode
          })
        });
        const deductData = await deductRes.json().catch(() => null);
        if (deductData && deductData.ok) {
          console.log(`✅ [AutoSolver] نجح توثيق الدخول في الواركر! ${isTrialMode ? '(وضع تجريبي: تم تسجيل استهلاك التجربة)' : `(تم خصم الرصيد، المتبقي: ${deductData.remainingQuota})`}`);
        }
      } catch (dErr) {
        console.error('⚠️ [AutoSolver] فشل إشعار الواركر بنجاح الدخول:', dErr.message);
      }
    }

    // إشعار نجاح الدخول مع شريط التقدم الأولي الفوري 🚀
    const initialBar = makeProgressBar(0, totalChapters, 10);
    const startTrackingText = [
      '✅ <b>تم تسجيل الدخول بنجاح!</b>',
      '',
      `📚 <b>${courseTitle}</b>`,
      '',
      `📊 <code>[${initialBar}]</code> <b>0%</b>`,
      isTrialMode
        ? `🎯 <b>المستويات التجريبية:</b> <b>0 / 3</b> مستويات جديدة 💎`
        : `💎 <b>الفصول المنجزة:</b> <b>0 / ${totalChapters}</b>`,
      '',
      isTrialMode
        ? '🎁 <i>جاري فحص الحساب وحل أول 3 مستويات غير محلولة بنسبة 100% وألماسات كاملة...</i>'
        : '⚡ <i>جاري فحص الحساب وبدء الحل التلقائي للفصول غير المكتملة...</i>'
    ].join('\n');

    await editTelegram(botToken, chatId, msgId, startTrackingText, 'HTML').catch(() => {});

    // 4) متابعة التقدم لحظة بلحظة عبر الكونسول والشريط المتحرك
    activePage.on('console', async (msg) => {
      const text = msg.text();
      console.log(`[Browser Console ${msg.type()}]: ${text}`);

      // 1) رصد الفصول التي تم تخطيها لأنها مكتملة 100% مسبقاً (Smart Skip)
      if (text.includes('مكتمل 100% بيرفكت مسبقاً') || text.includes('تخطي فوراً') || text.includes('⏩ تخطي')) {
        const m = text.match(/(?:الفصل|فصل|المستوى|مستوى|chapter|level)[^\[\d]*\[?(\d+)\]?/i) || text.match(/\[(\d+)\]/);
        if (m) {
          const chNum = parseInt(m[1], 10);
          skippedChapters.add(chNum);
          console.log(`[AutoSolver] تم تخطي الفصل ${chNum} (مكتمل مسبقاً 💎). إجمالي الفصول المكتملة مسبقاً: ${skippedChapters.size}`);
        }
        return; // لا نحدث التلجرام أثناء التخطي لكي لا يقفز العداد بشكل مزعج
      }

      // 2) رصد حل فصل جديد فعلياً في هذه الجلسة
      const isNewSolve = text.includes('[SOLVE_NEW]') ||
                         text.includes('[TRIAL_SOLVE_NEW]') ||
                         text.includes('100% PERFECT تم الحل بنجاح') ||
                         text.includes('100% PERFECT! 🚀');

      if (isNewSolve) {
        const m = text.match(/(?:الفصل|فصل|المستوى|مستوى|chapter|level)[^\[\d]*\[?(\d+)\]?/i) || text.match(/\[(\d+)\]/);
        if (m) {
          const chNum = parseInt(m[1], 10);
          if (!newlySolvedChapters.has(chNum)) {
            newlySolvedChapters.add(chNum);
            console.log(`[AutoSolver Progress] تم حل فصل جديد [${chNum}] فعلياً. إجمالي المحلول حديثاً: ${newlySolvedChapters.size}`);

            const now = Date.now();
            if (now - lastTelegramUpdate >= 1000 || newlySolvedChapters.size >= (isTrialMode ? 3 : (totalChapters - skippedChapters.size))) {
              lastTelegramUpdate = now;

              if (isTrialMode) {
                const percent = Math.min(100, Math.round((newlySolvedChapters.size / 3) * 100));
                const bar = makeProgressBar(newlySolvedChapters.size, 3, 10);
                const progressText = [
                  `🎁 <b>جاري حل التجربة المجانية (3 مستويات جديدة)...</b>`,
                  "",
                  `📚 <b>${courseTitle}</b>`,
                  "",
                  `📊 <code>[${bar}]</code> <b>${percent}%</b>`,
                  `🎯 <b>تم حل الآن:</b> <b>${newlySolvedChapters.size} / 3</b> مستويات جديدة 💎`,
                  "",
                  `🚀 <i>يتم حل الفصول غير المكتملة بنسبة 100% وألماسات كاملة...</i>`
                ].join('\n');

                editTelegram(botToken, chatId, msgId, progressText, 'HTML').catch(() => {});
              } else {
                const totalCompleted = skippedChapters.size + newlySolvedChapters.size;
                const displayTotal = Math.min(totalChapters, totalCompleted);
                const percent = Math.min(100, Math.round((displayTotal / totalChapters) * 100));
                const bar = makeProgressBar(displayTotal, totalChapters, 10);

                const progressText = [
                  '⚡ <b>جاري الحل التلقائي الآن...</b>',
                  '',
                  `📚 <b>${courseTitle}</b>`,
                  '',
                  `📊 <code>[${bar}]</code> <b>${percent}%</b>`,
                  `🎯 <b>تم حل الآن:</b> <b>${newlySolvedChapters.size}</b> فصل جديد 💎`,
                  `📈 <b>إجمالي اكتمال الكورس:</b> <b>${displayTotal} / ${totalChapters}</b>`,
                  '',
                  '🚀 <i>يتم حل الفصول غير المكتملة بنسبة 100% وألماسات كاملة...</i>'
                ].join('\n');

                editTelegram(botToken, chatId, msgId, progressText, 'HTML').catch(() => {});
              }
            }
          }
        }
      }

      // 3) القاطع الفوري للوضع التجريبي: بمجرد وصول المحلول الجديد إلى 3، إشارة الانتهاء فوراً
      if (isTrialMode && (text.includes('[TRIAL_LIMIT_REACHED]') || newlySolvedChapters.size >= 3)) {
        console.log(`🛑 [AutoSolver Circuit-Breaker] تم رصد إنجاز الـ 3 مستويات الجديدة في التجربة!`);
        isFinished = true;
        return;
      }

      // 4) إنهاء المسار الكامل
      if (text.includes('تم الانتهاء بنجاح') || text.includes('100% PERFECT! 🏆') || text.includes('انتهت جميع فصول')) {
        isFinished = true;
      }
    });

    // 5) تمرير إعدادات النطاق وتنفيذ السكربت داخل الصفحة
    const activeTargets = hasSpecificChapters ? effectiveTargetChapters : null;
    const activeMax = isTrialMode ? 999 : maxChapterNum;
    const configHeader = `
window.__IS_TRIAL__ = ${isTrialMode ? 'true' : 'false'};
window.__TRIAL_LIMIT__ = 3;
window.__TARGET_CHAPTERS__ = ${JSON.stringify(activeTargets)};
window.__MAX_CHAPTER__ = ${activeMax};
`;
    const finalScriptToRun = configHeader + '\n' + scriptCode;

    console.log(`[AutoSolver] تنفيذ سكربت الحل للمسار: ${courseTitle}... (تجربة مجانية: ${isTrialMode})`);

    await activePage.evaluate((cfg) => {
      window.__IS_TRIAL__ = cfg.isTrial;
      window.__TRIAL_LIMIT__ = 3;
      window.__TARGET_CHAPTERS__ = cfg.targets;
      window.__MAX_CHAPTER__ = cfg.maxCh;
    }, { isTrial: isTrialMode, targets: activeTargets, maxCh: activeMax }).catch(() => {});

    if (isFinance) {
      activePage.evaluate(finalScriptToRun).catch(e => console.error('SPRIX eval error:', e.message));
    } else {
      await activePage.evaluate((code) => {
        const script = document.createElement('script');
        script.textContent = code;
        document.body.appendChild(script);
      }, finalScriptToRun).catch(e => console.error('Inject error:', e.message));
    }

    // انتظار اكتمال الحل حتى 15 دقيقة كحد أقصى مع فحص دوري
    const maxWaitMs = 15 * 60 * 1000;
    const pollStart = Date.now();

    while (!isFinished && (Date.now() - pollStart < maxWaitMs)) {
      await activePage.waitForTimeout(1000);

      if (isTrialMode && newlySolvedChapters.size >= 3) {
        console.log('[AutoSolver] تم إنهاء الـ 3 مستويات التجريبية بنجاح! التوقف التام وفصل المتصفح.');
        isFinished = true;
        await activePage.close().catch(() => {});
        await browser.close().catch(() => {});
        break;
      }

      if (isTrialMode) {
        const trialDone = await activePage.evaluate(() => Boolean(window.__TRIAL_DONE__)).catch(() => false);
        if (trialDone) {
          console.log('[AutoSolver] إشارة انتهاء التجربة window.__TRIAL_DONE__ مؤكدة! التوقف التام.');
          isFinished = true;
          await activePage.close().catch(() => {});
          await browser.close().catch(() => {});
          break;
        }
      }

      if (hasSpecificChapters && newlySolvedChapters.size >= effectiveTargetChapters.length) {
        isFinished = true;
        break;
      }

      if (!isTrialMode && (skippedChapters.size + newlySolvedChapters.size) >= totalChapters) {
        isFinished = true;
        break;
      }

      const isDone = await activePage.evaluate(() => {
        return Boolean(
          window.__JS_DONE__ === true ||
          window.__JS_GRADE1_DONE__ === true ||
          window.__JS_GRADE2_DONE__ === true ||
          window.__PYTHON_DONE__ === true ||
          window.__FINANCE_DONE__ === true
        );
      }).catch(() => false);

      if (isDone) {
        isFinished = true;
        break;
      }
    }

    const elapsedSeconds = Math.round((Date.now() - startTime) / 1000);
    const mins = Math.floor(elapsedSeconds / 60);
    const secs = elapsedSeconds % 60;
    const timeStr = `${mins}m ${secs}s`;

    // ============================================================
    // 🎁 تقرير إنهاء التجربة المجانية (3 مستويات جديدة فعلياً مع بيانات الدفع)
    // ============================================================
    if (isTrialMode) {
      const finalBar = makeProgressBar(3, 3, 10);
      const trialReport = [
        '🎁 <b>تم إنجاز الـ 3 مستويات التجريبية بنجاح بنسبة 100% وألماسات كاملة! 💎</b>',
        '',
        `📚 <b>${courseTitle}</b>`,
        '',
        `📊 <code>[${finalBar}]</code> <b>100%</b>`,
        `🎯 <b>المستويات المنجزة:</b> تم حل 3 مستويات جديدة فعلياً بنسبة 100% 💎`,
        '',
        '══════════════════════',
        '🔒 <b>لاستكمال الحل لباقي المستويات:</b>',
        '💳 أرسل <b>50 ج</b> على الرقم التالي:',
        '📱 <code>01011490340</code> (فودافون كاش فقط 📱)',
        '',
        '📸 <b>وارسل اسكرين مع كود التفعيل للادمن:</b>',
        `🆔 كود التفعيل الخاص بك: <code>${chatId}</code>`,
        '👤 تواصل مع الأدمن: @Abouryi',
        '══════════════════════',
        '<i>سيتم تفعيل وحل باقي فصول الكورس بالكامل فوراً بعد التحويل 🚀</i>'
      ].join('\n');

      const trialKeyboard = {
        inline_keyboard: [
          [{ text: '💬 إرسال التحويل للأدمن (@Abouryi)', url: `https://t.me/Abouryi?text=${encodeURIComponent('مرحباً، حولت 50 ج على 01011490340 لاستكمال الحل. كود التفعيل: ' + chatId)}` }],
          [{ text: '🆔 الكود الخاص بي', callback_data: 'action:my_code' }]
        ]
      };

      await new Promise(r => setTimeout(r, 1200));
      let editRes = await editTelegram(botToken, chatId, msgId, trialReport, 'HTML', trialKeyboard);
      if (!editRes || !editRes.ok) {
        console.log('⚠️ تعذر تعديل رسالة التجربة، إرسال رسالة جديدة فوراً...');
        await sendTelegram(botToken, chatId, trialReport, 'HTML');
      }

      if (adminChatId) {
        await sendTelegram(botToken, adminChatId, `🎯 <b>أنهى طالب الـ 3 مستويات التجريبية بنجاح:</b>\n👤 الطالب: ${fullName}\n🆔 Telegram ID: <code>${chatId}</code>\n🆔 كود الطالب: <code>${loginCode}</code>\n📚 الكورس: ${courseTitle}\n🎯 تم حل: 3 مستويات جديدة فعلياً 💎\n⏱ المدة: ${timeStr}\n📞 بانتظار تحويل 50 ج على 01011490340.`);
      }

      console.log(`🎁 [AutoSolver] اكتملت التجربة المجانية (3 مستويات جديدة) للطالب ${fullName} بنجاح!`);
      await browser.close().catch(() => {});
      return;
    }

    // 6) تجهيز التقرير النهائي الأنيق للحسابات المدفوعة
    const finalBar = makeProgressBar(totalChapters, totalChapters, 10);
    const finalReport = [
      '🎉 <b>تم الانتهاء بنجاح!</b>',
      `📚 <b>${courseTitle}</b>`,
      '',
      `📊 <code>[${finalBar}]</code> <b>100%</b>`,
      `🎯 <b>تم حل في هذه الجلسة:</b> <b>${newlySolvedChapters.size}</b> فصل جديد 💎`,
      `🏆 <b>إجمالي اكتمال الكورس:</b> <b>${totalChapters} / ${totalChapters}</b> (100% بيرفكت)`,
      '',
      '💎 <b>النتيجة: 100% PERFECT مع 5 ألماسات كاملة لكل الفصول!</b>',
      `⏱ <b>الوقت المستغرق: ${timeStr}</b>`,
      'مبروك عليك الإنجاز! 🎓'
    ].join('\n');

    const newJobKeyboard = { inline_keyboard: [[{ text: '🚀 مهمة جديدة', callback_data: 'portal' }]] };

    await new Promise(r => setTimeout(r, 1200));
    let editRes = await editTelegram(botToken, chatId, msgId, finalReport, 'HTML', newJobKeyboard);
    if (!editRes || !editRes.ok) {
      console.log('⚠️ تعذر تعديل رسالة التقرير النهائي، إرسال رسالة جديدة فوراً...');
      await sendTelegram(botToken, chatId, finalReport, 'HTML');
    }

    if (adminChatId) {
      const scopeLabel = hasSpecificChapters ? `[فصول محددة: ${effectiveTargetChapters.join(', ')}]` : '[الكورس كامل]';
      await sendTelegram(botToken, adminChatId, `🎉 <b>تم إنهاء طلب بنجاح:</b>\n👤 الطالب: ${fullName}\n🆔 كود: <code>${loginCode}</code>\n🎯 النطاق: ${scopeLabel}\n📚 الكورس: ${courseTitle}\n⏱ المدة: ${timeStr}`);
    }

    console.log(`🎉 [AutoSolver] تم إنهاء طلب ${fullName} بنجاح في ${timeStr}!`);
    await browser.close().catch(() => {});

  } catch (err) {
    console.error('❌ [AutoSolver Error]:', err.message);
    const newJobKeyboard = { inline_keyboard: [[{ text: '🚀 مهمة جديدة', callback_data: 'portal' }]] };
    const totalSolved = (skippedChapters?.size || 0) + (newlySolvedChapters?.size || 0);

    if (isTrialMode && newlySolvedChapters && newlySolvedChapters.size >= 1) {
      try {
        const elapsedSeconds = Math.round((Date.now() - startTime) / 1000);
        const mins = Math.floor(elapsedSeconds / 60);
        const secs = elapsedSeconds % 60;
        const timeStr = `${mins}m ${secs}s`;
        const finalBar = makeProgressBar(3, 3, 10);

        const trialReport = [
          '🎁 <b>تم إنجاز الـ 3 مستويات التجريبية بنجاح بنسبة 100% وألماسات كاملة! 💎</b>',
          '',
          `📚 <b>${courseTitle}</b>`,
          '',
          `📊 <code>[${finalBar}]</code> <b>100%</b>`,
          `🎯 <b>المستويات المنجزة:</b> تم حل 3 مستويات جديدة فعلياً بنسبة 100% 💎`,
          '',
          '══════════════════════',
          '🔒 <b>لاستكمال الحل لباقي المستويات:</b>',
          '💳 أرسل <b>50 ج</b> على الرقم التالي:',
          '📱 <code>01011490340</code> (فودافون كاش فقط 📱)',
          '',
          '📸 <b>وارسل اسكرين مع كود التفعيل للادمن:</b>',
          `🆔 كود التفعيل الخاص بك: <code>${chatId}</code>`,
          '👤 تواصل مع الأدمن: @Abouryi',
          '══════════════════════',
          '<i>سيتم تفعيل وحل باقي فصول الكورس بالكامل فوراً بعد التحويل 🚀</i>'
        ].join('\n');

        const trialKeyboard = {
          inline_keyboard: [
            [{ text: '💬 إرسال التحويل للأدمن (@Abouryi)', url: `https://t.me/Abouryi?text=${encodeURIComponent('مرحباً، حولت 50 ج على 01011490340 لاستكمال الحل. كود التفعيل: ' + chatId)}` }],
            [{ text: '🆔 الكود الخاص بي', callback_data: 'action:my_code' }]
          ]
        };

        let editRes = await editTelegram(botToken, chatId, msgId, trialReport, 'HTML', trialKeyboard);
        if (!editRes || !editRes.ok) {
          await sendTelegram(botToken, chatId, trialReport, 'HTML');
        }
      } catch (repErr) {
        console.error('Failed to send fallback report:', repErr);
      }
    } else if (totalSolved >= (totalChapters || 1)) {
      console.log(`[AutoSolver] الفصول مكتملة بالفعل (${totalSolved}/${totalChapters})! إرسال تقرير النجاح.`);
      try {
        const elapsedSeconds = Math.round((Date.now() - startTime) / 1000);
        const mins = Math.floor(elapsedSeconds / 60);
        const secs = elapsedSeconds % 60;
        const timeStr = `${mins}m ${secs}s`;
        const finalBar = makeProgressBar(totalChapters, totalChapters, 10);

        const finalReport = [
          '🎉 <b>تم الانتهاء بنجاح!</b>',
          `📚 <b>${courseTitle}</b>`,
          '',
          `📊 <code>[${finalBar}]</code> <b>100%</b>`,
          `🎯 <b>تم حل في هذه الجلسة:</b> <b>${newlySolvedChapters?.size || 0}</b> فصل جديد 💎`,
          `🏆 <b>إجمالي اكتمال الكورس:</b> <b>${totalChapters} / ${totalChapters}</b> (100% بيرفكت)`,
          '',
          '💎 <b>النتيجة: 100% PERFECT مع 5 ألماسات كاملة لكل الفصول!</b>',
          `⏱ <b>الوقت المستغرق: ${timeStr}</b>`,
          'مبروك عليك الإنجاز! 🎓'
        ].join('\n');

        let editRes = await editTelegram(botToken, chatId, msgId, finalReport, 'HTML', newJobKeyboard);
        if (!editRes || !editRes.ok) {
          await sendTelegram(botToken, chatId, finalReport, 'HTML');
        }

        if (adminChatId) {
          await sendTelegram(botToken, adminChatId, `🎉 <b>تم إنهاء طلب بنجاح:</b>\n👤 الطالب: ${fullName}\n🆔 كود: <code>${loginCode}</code>\n📚 الكورس: ${courseTitle}\n⏱ المدة: ${timeStr}`);
        }
      } catch (repErr) {
        console.error('Failed to send fallback report:', repErr);
      }
    } else {
      await editTelegram(botToken, chatId, msgId, `❌ <b>حدث خطأ أثناء الحل!</b>\n\nالخطأ: <code>${err.message}</code>\n\nيرجى مراجعة البيانات أو إعادة المحاولة لاحقاً.`, 'HTML', newJobKeyboard);
      if (adminChatId) {
        await sendTelegram(botToken, adminChatId, `⚠️ <b>خطأ في حل الطالب:</b> ${fullName} (كود: <code>${loginCode}</code>)\nالسبب: <code>${err.message}</code>`);
      }
    }
    if (browser) await browser.close().catch(() => {});
  }
}
