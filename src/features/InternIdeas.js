import { html } from '../lib/html.js';
import { useState, useEffect } from 'preact/hooks';

// Content Idea page for @serigama.intern: a podcast series where Iza and Alya read real
// comments about intern life and talk them through from two sides. Opened from the
// Content Calendar ("🎙️ Content idea") when serigama.intern (or All accounts) is shown.
// Comment screenshots and the two inspo videos live in public/guide/intern/.

const DIR = './public/guide/intern/';

// Each episode: the comment (screenshot), what it says, and the two sides Iza and Alya take.
const EPISODES = [
  { n: 1, who: 'TikTok comment · 347 likes', title: 'Lepas punch card, semua hilang',
    gist: 'First day of intern: after punching in, everyone vanished upstairs to eat, and she was left alone at the front desk answering calls with no idea what to say.',
    iza: 'Tak patut. Intern baru belum tahu apa-apa, takkan suruh jaga telefon sorang-sorang tanpa brief.',
    alya: 'Tapi itu tanda dorang percaya. Peluang belajar — cuma sebelum dorang turun, tanya: “Kalau orang call, saya nak jawab apa?”',
    hook: '“Hari pertama intern, aku kena tinggal jaga telefon sorang-sorang…”' },
  { n: 2, who: 'TikTok comment · 30 likes', title: 'Nak stop, tapi nanti tak graduate',
    gist: 'One month in, really wants to quit, but can\'t — no internship, no graduation.',
    iza: 'Perasaan tu valid. Burnout masa intern memang wujud, jangan pendam.',
    alya: 'Intern ada tarikh tamat. Cari satu benda kecil yang best setiap minggu. Kalau betul-betul toksik, cakap dengan supervisor universiti — bukan senyap je.',
    hook: '“Sebulan intern dan aku dah nak berhenti…”' },
  { n: 3, who: 'TikTok comment', title: 'Bawa bekal roti, segan makan sorang',
    gist: '3 days into intern, brings bread from home because too shy to eat alone at the canteen (with a photo of the bread 😂).',
    iza: 'Relatable gila. Tak salah pun bawa bekal — jimat lagi.',
    alya: 'Tapi jangan biar segan buat kau sorang terus. Esok ajak sorang staff: “Kak, lunch kat mana selalu?” — satu ayat je.',
    hook: '“Siapa intern yang bawa roti sebab segan makan sorang? 🍞”' },
  { n: 4, who: 'TikTok comment · 43 likes', title: 'Dipalaukan, semua dah ada puak',
    gist: 'First job after graduating: everyone already had their own group, nobody answered her questions, she ate alone.',
    iza: 'Office kena ada orang yang bertanggungjawab sambut orang baru. Itu salah tempat kerja, bukan salah dia.',
    alya: 'Kadang orang bukan benci — dorang busy. Pilih satu orang, tanya soalan spesifik, bukan “nak buat apa?”.',
    hook: '“First day kerja, semua dah ada geng sendiri…”' },
  { n: 5, who: 'TikTok comment', title: 'Officemate semua pakcik — jadi babysitter',
    gist: 'Separated from her friend, placed with older men. Awkward for 2 days, then close: she babysat their kids after school and brought breakfast — they missed it when she didn\'t. Many have retired now.',
    iza: 'Inilah sebab intern boleh jadi kenangan paling best — mula janggal, habis jadi family.',
    alya: 'Comel, tapi ingat: kau datang nak belajar. Jangan sampai jadi “budak suruh-suruh” je — set had dengan cara baik.',
    hook: '“Intern aku bertukar jadi babysitter anak-anak officemate 🤣”' },
  { n: 6, who: 'TikTok comment', title: 'Office senyap macam kubur',
    gist: 'Not only interns — new staff too. One week in, just smiling at the wall, scared to chew rice too loudly because the office is so quiet.',
    iza: 'Office senyap memang seram. Bunyi kunyah pun rasa bergema 😂',
    alya: 'Senyap tak semestinya tak mesra. Ada office yang fokus. Tegur dulu masa pantry — selalunya orang pun tunggu orang lain mula.',
    hook: '“Office aku senyap sampai aku takut nak kunyah nasi…”' },
  { n: 7, who: 'Threads · 22 likes', title: 'Tanya kena perli, tak tanya kena marah',
    gist: 'Ask a question → get mocked. Don\'t ask → do it wrong and get scolded. “Macam ni ke intern?”',
    iza: 'Intern dalam keadaan serba salah. Supervisor patut buat intern rasa selamat untuk bertanya.',
    alya: 'Dari sisi supervisor: cuba dulu, lepas tu tanya sambil tunjuk apa yang dah cuba. “Saya dah buat A dan B, betul ke?” — orang takkan perli.',
    hook: '“Tanya salah, tak tanya pun salah. Habis intern nak buat apa?”' },
  { n: 8, who: 'Threads · boss\'s side · 2.3K likes · 132 replies', title: 'Bila boss pula yang luah pasal intern',
    gist: 'A company owner: first time getting an intern who was always late, took the office key so others had to wait, walked into the CEO\'s room, didn\'t answer WhatsApp or calls, kept asking “dah boleh balik belum?”, then said burnout on day 3 and went MIA.',
    iza: 'Mungkin ada benda jadi kat dia yang kita tak tahu. Day 3 burnout tu mungkin jeritan minta tolong.',
    alya: 'Tapi profesional tetap profesional. Kunci office, call tak angkat — itu beri kesan pada orang lain. Kalau ada masalah, beritahu.',
    hook: '“Hari ini kita baca luahan BOSS pula pasal intern dia…”' },
];

const INSPO = [
  { n: 1, name: 'The Chic Code podcast (@thechiccodepodcast)', len: '1:25',
    copy: [
      'Same set every episode: two mics, two hosts, one backdrop (curtain) — people recognise the series in 1 second.',
      'Episode title bar on top (“Ep 445: …”) — makes it feel like a real series and makes people want to binge.',
      'Bold captions with ONE highlighted word per line.',
      'Picture cut-ins when they mention something (pajak gadai, laksa) — keeps the eyes busy.',
      'Cuts between two-shot and single close-ups when each host talks.',
    ] },
  { n: 2, name: 'Wait, What?! podcast (@waitwhatthepod)', len: '0:24',
    copy: [
      'Logo / series name in the first second.',
      'Big one-word captions in the middle of the screen, synced to speech.',
      'Cosy sofa set — casual, like two friends chatting, not a studio.',
      'Short (under 30 s) — one point, one laugh, done. Good for teaser clips.',
    ] },
];

export function InternIdeas({ onBack }) {
  const [zoom, setZoom] = useState(null);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') setZoom(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const card = (title, body) => html`<div class="card card-pad section-gap"><div class="card-title">${title}</div>${body}</div>`;

  return html`<div class="tg">
    <div class="page-head">
      <div>
        <div class="eyebrow">Planning · Content idea</div>
        <h1 class="page-title">🎙️ Content idea: Intern podcast <span class="muted" style=${{ fontWeight: 500, fontSize: '0.6em' }}>· @serigama.intern</span></h1>
      </div>
      <div class="page-actions"><button class="btn" onClick=${onBack}>← Back to calendar</button></div>
    </div>

    <div class="card card-pad section-gap tg-lead">
      <strong>The idea:</strong> a podcast series where <strong>Iza and Alya</strong> read a real comment about intern life —
      from Threads or from our own comment sections — and talk about it. They <strong>don't 100% agree</strong>:
      one sees it from the intern's side, the other pushes back from the other side (boss, staff, “real world”).
      Every episode ends with a takeaway both can agree on, and asks viewers for their own story — which becomes the next episode.
      <div style=${{ marginTop: '8px' }}>Why it fits: our biggest @serigama.intern hit (“Baru first day dah start counting days…”, 950K views)
      was a relatable intern feeling. The comments under it are full of stories like the ones below — ready-made episodes.</div>
    </div>

    ${card('🎬 Episode format (45–90 seconds)', html`<div style=${{ overflowX: 'auto' }}><table class="atable">
      <thead><tr><th>Time</th><th>What happens</th><th>Tip</th></tr></thead>
      <tbody>
        <tr><td>0–3 s</td><td><strong>Hook:</strong> the comment on screen (screenshot pops up) and one host reads the most painful / funny line.</td><td>Our hits hold 65%+ at 3 s. Start with the comment, never “Hai guys, welcome…”.</td></tr>
        <tr><td>3–25 s</td><td><strong>Side 1 (Iza):</strong> reacts and takes the intern's side.</td><td>Real reaction, laugh, share a similar moment.</td></tr>
        <tr><td>25–50 s</td><td><strong>Side 2 (Alya):</strong> “Tapi kan…” — the other side.</td><td>Disagree respectfully. The small debate keeps people watching.</td></tr>
        <tr><td>50–70 s</td><td><strong>Middle ground:</strong> one practical tip both agree on.</td><td>This is what people save and share.</td></tr>
        <tr><td>Last 5 s</td><td><strong>CTA:</strong> “Korang team Iza ke team Alya? Comment cerita intern korang — kita baca next episode.”</td><td>Comments = next episode's material.</td></tr>
      </tbody>
    </table></div>`)}

    ${card('📋 Series rules', html`<ul class="tg-list">
      <li><strong>Two ways, always.</strong> Iza and Alya never fully agree on the first take. Swap sides between episodes so nobody is always “the strict one”.</li>
      <li><strong>Same look every time:</strong> same corner, two mics, a series name + episode number on top (e.g. <em>“Intern Ke Tu? · Ep 3”</em>).</li>
      <li><strong>Captions</strong> on everything, one highlighted word per line. <strong>Cut-in pictures</strong> when they mention something (roti, telefon, punch card).</li>
      <li><strong>Show the comment</strong> on screen, but <strong>hide the commenter's name and photo</strong> (blur or crop) unless they agree — and never name their company.</li>
      <li><strong>Never mock the commenter.</strong> Laugh at the situation, not the person.</li>
      <li><strong>Post</strong> the full clip on TikTok (@serigama.intern) and a short 20–30 s cut (one hot take) as a teaser.</li>
    </ul>`)}

    ${card('🔎 Where to collect comments', html`<ul class="tg-list">
      <li><strong>Our own comment sections</strong> — especially the 950K “counting days” video. Post Performance → @serigama.intern lists every video.</li>
      <li><strong>Threads:</strong> search “intern”, “first day kerja”, “supervisor”, “officemate”. Boss-side posts (like example 8) make the best two-sided episodes.</li>
      <li>Keep a list: paste each good comment into a new Content Calendar item (title = the comment's topic) so the team can pick the next episode.</li>
    </ul>`)}

    <div class="card card-pad section-gap">
      <div class="card-title">💬 Episode ideas from real comments <span class="muted" style=${{ fontWeight: 400 }}>(tap a screenshot to enlarge)</span></div>
      <div class="tg-grid">
        ${EPISODES.map((e, i) => html`<div class="tg-ex">
          <button class="tg-shot" onClick=${() => setZoom({ src: DIR + e.n + '.jpg', alt: e.title })} aria-label=${'Enlarge comment ' + (i + 1)}>
            <img src=${DIR + e.n + '.jpg'} alt=${'Comment: ' + e.title} loading="lazy" />
          </button>
          <div class="tg-ex-body">
            <div class="tg-num">Episode idea ${i + 1} · ${e.who}</div>
            <div class="tg-ex-title">${e.title}</div>
            <p>${e.gist}</p>
            <p class="ii-side ii-iza"><strong>Iza:</strong> ${e.iza}</p>
            <p class="ii-side ii-alya"><strong>Alya:</strong> ${e.alya}</p>
            <p class="tg-copy"><strong>Hook:</strong> ${e.hook}</p>
          </div>
        </div>`)}
      </div>
    </div>

    <div class="card card-pad section-gap">
      <div class="card-title">📺 Inspo: how it should look</div>
      <div class="ii-vids">
        ${INSPO.map((v) => html`<div class="ii-vid">
          <video src=${DIR + 'inspo-' + v.n + '.mp4'} poster=${DIR + 'inspo-' + v.n + '.jpg'} controls playsinline preload="none"></video>
          <div class="tg-ex-body">
            <div class="tg-num">Inspo ${v.n} · ${v.len}</div>
            <div class="tg-ex-title">${v.name}</div>
            <p><strong>What to copy:</strong></p>
            <ul class="tg-list">${v.copy.map((c) => html`<li>${c}</li>`)}</ul>
          </div>
        </div>`)}
      </div>
    </div>

    ${card('📈 Check after each episode (in this planner)', html`<ul class="tg-list">
      <li>Post Performance → @serigama.intern: <strong>3-second hook</strong> (aim 65%+) and <strong>watched full</strong> (aim 20%+).</li>
      <li><strong>Comments</strong> — did people share their own stories? Those are next week's episodes.</li>
      <li>Which side got more “team Iza / team Alya” votes? Do more of the topics that split people.</li>
    </ul>`)}

    ${zoom ? html`<div class="overlay tg-zoom" onClick=${() => setZoom(null)} role="dialog" aria-modal="true" aria-label="Screenshot">
      <img src=${zoom.src} alt=${zoom.alt} onClick=${(ev) => ev.stopPropagation()} />
      <button class="x-btn tg-zoom-x" onClick=${() => setZoom(null)} aria-label="Close">×</button>
    </div>` : ''}
  </div>`;
}
