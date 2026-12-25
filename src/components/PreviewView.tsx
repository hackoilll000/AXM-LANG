import React, { useEffect, useRef, useState } from 'react';
import { Lock, Unlock, Plus, Trash2, Search, ShieldCheck, Globe } from 'lucide-react';
import { CompileOutput } from '../axm/compiler';
import { AxmExample } from '../axm/examples';

interface PreviewViewProps {
  selectedExample: AxmExample;
  output: CompileOutput;
}

interface VaultNote {
  id: string;
  title: string;
  ciphertext: string;
  plaintext: string;
  updated: string;
}

const INITIAL_NOTES: VaultNote[] = [
  {
    id: 'n1',
    title: 'Recovery Seed Shards',
    plaintext: 'Local offline recovery shards stored in isolated region memory.',
    ciphertext: '9f82c1e0a4b7d208...ML-KEM-1024',
    updated: 'Just now',
  },
  {
    id: 'n2',
    title: 'Mesh Peer Fingerprint',
    plaintext: 'SHA3-256: 4A91 7B20 E418 0C3F D812 699A',
    ciphertext: '31d4e7a2b081cc54...ML-KEM-1024',
    updated: '4m ago',
  },
];

async function encryptPreviewNote(text: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const enc = new TextEncoder().encode(text);
    const digest = await crypto.subtle.digest('SHA-256', enc);
    const hex = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    return `${hex.slice(0, 20)}...AES256/ML-KEM`;
  }
  return `sealed_${text.length}B...ML-KEM-1024`;
}

const FutureSafePreview: React.FC = () => {
  const [notes, setNotes] = useState<VaultNote[]>(INITIAL_NOTES);
  const [locked, setLocked] = useState(false);
  const [search, setSearch] = useState('');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');

  const visible = notes.filter(
    (n) =>
      n.title.toLowerCase().includes(search.toLowerCase()) ||
      (!locked && n.plaintext.toLowerCase().includes(search.toLowerCase()))
  );

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !body.trim()) return;
    const cipher = await encryptPreviewNote(body.trim());
    setNotes((prev) => [
      {
        id: String(Date.now()),
        title: title.trim(),
        plaintext: body.trim(),
        ciphertext: cipher,
        updated: 'Just now',
      },
      ...prev,
    ]);
    setTitle('');
    setBody('');
  };

  return (
    <div className="max-w-3xl mx-auto p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#27272E] pb-4">
        <div>
          <h2 className="text-xl font-semibold text-[#F0F0F2]">FutureSafe</h2>
          <p className="text-xs text-[#A1A1AA] mt-1">
            Expanded from 4-line AXM Blueprint · Offline Vault · ML-KEM-1024 · Dark Surface #121214
          </p>
        </div>
        <button
          onClick={() => setLocked((v) => !v)}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-md bg-[#E5A93C] text-[#121214] hover:bg-[#F0BA54] transition-colors cursor-pointer"
        >
          {locked ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
          {locked ? 'Unlock Vault' : 'Lock Vault'}
        </button>
      </div>

      <div className="relative">
        <Search className="w-4 h-4 text-[#71717A] absolute left-3 top-1/2 -translate-y-1/2" />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search encrypted notes..."
          className="w-full bg-[#18181B] border border-[#2B2B32] rounded-md pl-9 pr-3 py-2 text-sm text-[#F0F0F2] placeholder:text-[#71717A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A93C]"
        />
      </div>

      <form onSubmit={handleAdd} className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-4 rounded-lg bg-[#18181B] border border-[#27272E]">
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Entry title"
          className="bg-[#121214] border border-[#2B2B32] rounded-md px-3 py-2 text-sm text-[#F0F0F2] placeholder:text-[#71717A] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#E5A93C]"
        />
        <input
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="Secret note body"
          className="bg-[#121214] border border-[#2B2B32] rounded-md px-3 py-2 text-sm text-[#F0F0F2] placeholder:text-[#71717A] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#E5A93C]"
        />
        <button
          type="submit"
          className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-sm font-medium bg-[#27272E] text-[#F0F0F2] rounded-md hover:bg-[#32323A] transition-colors cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          Seal Note
        </button>
      </form>

      <div className="divide-y divide-[#27272E] border border-[#27272E] rounded-lg bg-[#18181B]">
        {visible.length === 0 ? (
          <div className="p-8 text-center text-sm text-[#A1A1AA]">No matching vault records found.</div>
        ) : (
          visible.map((note) => (
            <div key={note.id} className="p-4 flex items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-sm font-medium text-[#F0F0F2]">
                  <ShieldCheck className="w-4 h-4 text-[#4ADE80] shrink-0" />
                  <span className="truncate">{note.title}</span>
                  <span className="text-xs font-normal text-[#71717A] ml-1">{note.updated}</span>
                </div>
                <p className="text-xs font-mono text-[#A1A1AA] mt-2 break-all">
                  {locked ? note.ciphertext : note.plaintext}
                </p>
              </div>
              <button
                onClick={() => setNotes((prev) => prev.filter((x) => x.id !== note.id))}
                aria-label={`Delete ${note.title}`}
                className="p-1.5 text-[#71717A] hover:text-[#F87171] transition-colors cursor-pointer shrink-0"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
};

const I18nWebPreview: React.FC = () => {
  const [locale, setLocale] = useState<'en' | 'hi' | 'ar'>('en');
  const strings = {
    en: { dir: 'ltr', title: 'AXM Portal', sub: 'Offline-first reactive web bundle with scoped CSS and typed API routes.', status: 'Offline-First Ready' },
    hi: { dir: 'ltr', title: 'AXM पोर्टल', sub: 'स्कोप्ड CSS और टाइप्ड API रूट्स के साथ ऑफ़लाइन-फर्स्ट वेब बंडल।', status: 'ऑफ़लाइन तैयार' },
    ar: { dir: 'rtl', title: 'بوابة AXM', sub: 'حزمة ويب سريعة بدون اتصال بالإنترنت مع دعم كامل للغة العربية.', status: 'جاهز بدون إنترنت' },
  } as const;
  const active = strings[locale];

  return (
    <div className="max-w-3xl mx-auto p-6 space-y-6">
      <div className="flex items-center justify-between border-b border-[#27272E] pb-4">
        <div className="flex items-center gap-2 text-sm text-[#D4D4D8]">
          <Globe className="w-4 h-4 text-[#E5A93C]" />
          <span>Compiled i18n Locale Preview</span>
        </div>
        <div className="flex items-center gap-1 bg-[#18181B] p-1 rounded-md border border-[#27272E]">
          {(['en', 'hi', 'ar'] as const).map((l) => (
            <button
              key={l}
              onClick={() => setLocale(l)}
              className={`px-3 py-1 text-xs font-medium rounded uppercase cursor-pointer ${
                locale === l ? 'bg-[#E5A93C] text-[#121214]' : 'text-[#A1A1AA] hover:text-[#F0F0F2]'
              }`}
            >
              {l}
            </button>
          ))}
        </div>
      </div>

      <div dir={active.dir} className="p-8 rounded-lg bg-[#18181B] border border-[#27272E] space-y-4">
        <div className="text-xs font-medium text-[#E5A93C]">{active.status}</div>
        <h2 className="text-3xl font-semibold text-[#F0F0F2]">{active.title}</h2>
        <p className="text-sm text-[#A1A1AA] max-w-xl leading-relaxed">{active.sub}</p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-4 border-t border-[#27272E] font-mono text-xs">
          <div><span className="text-[#4ADE80]">GET</span> <span className="text-[#D4D4D8]">/api/notes</span></div>
          <div><span className="text-[#E5A93C]">POST</span> <span className="text-[#D4D4D8]">/api/notes</span></div>
          <div><span className="text-[#60A5FA]">WS</span> <span className="text-[#D4D4D8]">/api/mesh</span></div>
        </div>
      </div>
    </div>
  );
};

const ArcadeGamePreview: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [score, setScore] = useState(0);
  const [running, setRunning] = useState(true);
  const playerX = useRef(0.5);
  const keys = useRef<Record<string, boolean>>({});

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => { keys.current[e.key] = true; };
    const onKeyUp = (e: KeyboardEvent) => { keys.current[e.key] = false; };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let raf = 0;
    let asteroids: Array<{ x: number; y: number; r: number; v: number }> = [];
    let frame = 0;
    let localScore = 0;

    const tick = () => {
      const w = canvas.width;
      const h = canvas.height;
      ctx.fillStyle = '#121214';
      ctx.fillRect(0, 0, w, h);

      // Perspective grid lines (shader preview aesthetic)
      ctx.strokeStyle = 'rgba(229, 169, 60, 0.14)';
      ctx.lineWidth = 1;
      for (let i = 0; i <= 10; i++) {
        const y = h * 0.45 + ((i * 22 + frame * 1.4) % (h * 0.55));
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }
      for (let i = -5; i <= 5; i++) {
        ctx.beginPath();
        ctx.moveTo(w / 2 + i * 28, h * 0.45);
        ctx.lineTo(w / 2 + i * 110, h);
        ctx.stroke();
      }

      if (running) {
        frame++;
        if (keys.current.ArrowLeft || keys.current.a || keys.current.A) playerX.current = Math.max(0.08, playerX.current - 0.015);
        if (keys.current.ArrowRight || keys.current.d || keys.current.D) playerX.current = Math.min(0.92, playerX.current + 0.015);
        if (frame % 26 === 0) {
          asteroids.push({ x: Math.random() * 0.86 + 0.07, y: 0.05, r: 10 + Math.random() * 14, v: 0.008 + Math.random() * 0.008 });
        }
        asteroids.forEach((a) => { a.y += a.v; });
        const px = playerX.current * w;
        const py = h - 38;
        asteroids = asteroids.filter((a) => {
          const ax = a.x * w;
          const ay = a.y * h;
          if (Math.hypot(ax - px, ay - py) < a.r + 14) {
            localScore = 0;
            setScore(0);
            return false;
          }
          if (a.y > 1.05) {
            localScore += 10;
            setScore(localScore);
            return false;
          }
          return true;
        });
      }

      // Draw asteroids
      for (const a of asteroids) {
        ctx.beginPath();
        ctx.arc(a.x * w, a.y * h, a.r, 0, Math.PI * 2);
        ctx.fillStyle = '#27272E';
        ctx.fill();
        ctx.strokeStyle = '#E5A93C';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      // Draw player craft
      const px = playerX.current * w;
      const py = h - 38;
      ctx.beginPath();
      ctx.moveTo(px, py - 16);
      ctx.lineTo(px - 14, py + 12);
      ctx.lineTo(px + 14, py + 12);
      ctx.closePath();
      ctx.fillStyle = '#E5A93C';
      ctx.fill();

      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [running]);

  return (
    <div className="max-w-3xl mx-auto p-6 space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-[#F0F0F2]">OrbitalDodge — ECS Loop Preview</h2>
          <p className="text-xs text-[#A1A1AA]">Move with Left/Right arrows or A/D keys · Fixed 16ms timestep</p>
        </div>
        <div className="flex items-center gap-4">
          <span className="text-sm font-mono text-[#E5A93C] tabular-nums">Score {score}</span>
          <button
            onClick={() => setRunning((r) => !r)}
            className="px-3 py-1.5 text-xs font-medium bg-[#18181B] border border-[#2B2B32] rounded-md text-[#F0F0F2] hover:bg-[#222228] cursor-pointer"
          >
            {running ? 'Pause' : 'Resume'}
          </button>
        </div>
      </div>
      <canvas
        ref={canvasRef}
        width={720}
        height={360}
        className="w-full rounded-lg border border-[#27272E] bg-[#121214]"
      />
    </div>
  );
};

export const PreviewView: React.FC<PreviewViewProps> = ({ selectedExample, output }) => {
  return (
    <div className="h-full overflow-auto bg-[#121214]">
      {selectedExample.id === 'futuresafe' ? (
        <FutureSafePreview />
      ) : selectedExample.id === 'web_fullstack' ? (
        <I18nWebPreview />
      ) : selectedExample.id === 'arcade_game' ? (
        <ArcadeGamePreview />
      ) : (
        <div className="max-w-4xl mx-auto p-6 space-y-4 h-full flex flex-col">
          <div>
            <h2 className="text-lg font-semibold text-[#F0F0F2]">Compiled Web Target Output</h2>
            <p className="text-xs text-[#A1A1AA] mt-0.5">
              Zero-framework HTML5 bundle generated directly from {selectedExample.fileName}
            </p>
          </div>
          <iframe
            title="AXM Compiled Web Preview"
            sandbox="allow-scripts"
            srcDoc={output.webHtml}
            className="w-full flex-1 min-h-[420px] rounded-lg border border-[#27272E] bg-[#121214]"
          />
        </div>
      )}
    </div>
  );
};
