import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { runAutoSolver } from './auto_solver.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function getScriptPath(filename) {
  const p1 = path.join(__dirname, filename);
  if (fs.existsSync(p1)) return p1;
  const p2 = path.join(__dirname, 'personal-runner', filename);
  if (fs.existsSync(p2)) return p2;
  return p1;
}

// ============================================================
// ⚡ نظام طابور المهام الذكي (Job Queue System)
// يسمح بحل 5 حسابات بالتوازي، ويضع الحسابات الإضافية في قائمة الانتظار
// ============================================================
const MAX_CONCURRENT_JOBS = process.env.MAX_CONCURRENT_JOBS ? parseInt(process.env.MAX_CONCURRENT_JOBS) : 5;
let activeJobs = 0;
const jobQueue = [];

function processQueue() {
  while (activeJobs < MAX_CONCURRENT_JOBS && jobQueue.length > 0) {
    const { studentData, solverScripts } = jobQueue.shift();
    activeJobs++;
    console.log(`\n🚀 [Queue] بدء تشغيل حساب: ${studentData.loginCode} (نشط: ${activeJobs}/${MAX_CONCURRENT_JOBS} | في الانتظار: ${jobQueue.length})`);

    (async () => {
      try {
        await runAutoSolver(studentData, solverScripts);
      } catch (err) {
        console.error(`❌ [Queue] خطأ أثناء حل ${studentData.loginCode}:`, err.message);
      } finally {
        activeJobs--;
        console.log(`✔️ [Queue] اكتملت معالجة الحساب ${studentData.loginCode}. (المتبقي قيد الحل: ${activeJobs})`);
        setImmediate(processQueue);
      }
    })();
  }
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');

  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    res.end();
    return;
  }

  const url = req.url || '';
  console.log(`[${new Date().toISOString()}] ${req.method} ${url}`);

  // استقبال طلبات الحل التلقائي من Cloudflare Worker / Telegram Bot
  if (req.method === 'POST' && url.includes('/solve')) {
    let bodyStr = '';
    req.on('data', chunk => bodyStr += chunk);
    req.on('end', () => {
      try {
        const studentData = JSON.parse(bodyStr);
        console.log('📥 وصل طلب حل جديد:', studentData.loginCode, '| كود المرور:', studentData.password, '| الصف:', studentData.grade, '| المادة:', studentData.subject, '| اللغة:', studentData.language);

        // تحميل السكربتات
        const solverScripts = {
          grade1: fs.readFileSync(getScriptPath('solve_all_100_percent.js'), 'utf8'),
          grade2Js: fs.readFileSync(getScriptPath('solve_grade2_js.js'), 'utf8'),
          python: fs.readFileSync(getScriptPath('solve_grade2_python.js'), 'utf8'),
          finance: fs.readFileSync(getScriptPath('solve_financial_literacy.js'), 'utf8'),
          enJs: fs.existsSync(getScriptPath('solve_en_js.js')) ? fs.readFileSync(getScriptPath('solve_en_js.js'), 'utf8') : '',
          enPy: fs.existsSync(getScriptPath('solve_en_python.js')) ? fs.readFileSync(getScriptPath('solve_en_python.js'), 'utf8') : ''
        };

        // الرد الفوري على Cloudflare Worker
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'queued', message: 'Solver job registered' }));

        // إذا كان السيرفر يحل حسابين بالفعل، يتم إشعار الطالب بترتيبه في الطابور
        if (activeJobs >= MAX_CONCURRENT_JOBS) {
          const queuePos = jobQueue.length + 1;
          console.log(`⏳ السيرفر يحل ${activeJobs} حسابات حالياً. تم وضع الحساب ${studentData.loginCode} في قائمة الانتظار (#${queuePos})`);

          if (studentData.botToken && studentData.chatId) {
            fetch(`https://api.telegram.org/bot${studentData.botToken}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id: studentData.chatId,
                text: `⏳ <b>تم استلام بياناتك بنجاح!</b>\n\n📌 <b>حالة السيرفر:</b> جاري حالياً حل حسابات سابقة.\n📊 <b>دورك في قائمة الانتظار:</b> #${queuePos}\n\n<i>سيبدأ حل حسابك تلقائياً فور انتهاء الحساب الجاري خلال دقائق معدودة 🚀</i>`,
                parse_mode: 'HTML'
              })
            }).catch(() => {});
          }
        }

        // إضافة المهمة للطابور ومعالجتها
        jobQueue.push({ studentData, solverScripts });
        processQueue();

      } catch (err) {
        console.error('Failed to parse POST /solve body:', err);
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // دعم تقديم ملفات السكربت للتشغيل اليدوي
  let filename = 'solve_all_100_percent.js';

  if (url.includes('ch25')) {
    filename = 'solve_ch25.js';
  } else if (url.includes('ch4')) {
    filename = 'solve_ch4_now.js';
  } else if (url.includes('check_py') || url.includes('status')) {
    filename = 'check_python_status.js';
  } else if (url.includes('finance') || url.includes('financial') || url.includes('spx')) {
    filename = 'solve_financial_literacy.js';
  } else if (url.includes('python') || url.includes('grade2_py') || url.includes('py')) {
    filename = 'solve_grade2_python.js';
  } else if (url.includes('grade2') || url.includes('js2')) {
    filename = 'solve_grade2_js.js';
  } else if (url.includes('audit')) {
    filename = 'audit_and_fix_1_to_42.js';
  } else if (url.includes('finish')) {
    filename = 'solve_all_9_to_42.js';
  }

  const filePath = getScriptPath(filename);

  try {
    const content = fs.readFileSync(filePath, 'utf8');
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
    res.end(content);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('Error reading ' + filePath + ': ' + err.message);
  }
});

const PORT = process.env.PORT || 9999;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`🚀 Server listening at http://0.0.0.0:${PORT}/ (Max Concurrent Jobs: ${MAX_CONCURRENT_JOBS})`);
  console.log('  POST /solve   => Auto-solve runner with Smart Queue for Telegram Bot');
  console.log('  GET /python   => Python Grade 2 solver script');
  console.log('  GET /grade2   => JS Grade 2 solver script');
  console.log('  GET /grade1   => JS Grade 1 solver script');
  console.log('  GET /finance  => SPRIX Financial Literacy solver script');
});
