import React, { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, RotateCcw, Copy, Check } from 'lucide-react';
import { simulateAlu8, simulateRiscV } from '../axm/hwSim';

export const SimulatorView: React.FC = () => {
  const [design, setDesign] = useState<'riscv' | 'alu8'>('riscv');
  const [radix, setRadix] = useState<'hex' | 'dec' | 'bin'>('hex');
  const [cursorCycle, setCursorCycle] = useState(5);
  const [colWidth, setColWidth] = useState(64);
  const [subTab, setSubTab] = useState<'waveform' | 'sv' | 'vcd'>('waveform');
  const [copied, setCopied] = useState(false);

  const sim = useMemo(() => (design === 'riscv' ? simulateRiscV(16) : simulateAlu8()), [design]);
  const safeCursor = Math.min(cursorCycle, sim.cycles.length - 1);
  const activeSnap = sim.cycles[safeCursor];

  const formatVal = (val: number, width: number): string => {
    if (width === 1) return String(val & 1);
    if (radix === 'dec') return String(val >>> 0);
    if (radix === 'bin') return '0b' + (val >>> 0).toString(2).padStart(Math.min(width, 8), '0');
    const digits = Math.max(1, Math.ceil(width / 4));
    return '0x' + (val >>> 0).toString(16).toUpperCase().padStart(Math.min(digits, 8), '0');
  };

  const downloadFile = (content: string, name: string) => {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Ignore
    }
  };

  const waveHeight = 40;
  const totalWidth = sim.cycles.length * colWidth;

  return (
    <div className="flex flex-col h-full bg-[#121214]">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-3 border-b border-[#27272E] bg-[#161619]">
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex items-center bg-[#121214] p-0.5 rounded-md">
            <button
              onClick={() => { setDesign('riscv'); setCursorCycle(5); }}
              className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap cursor-pointer ${
                design === 'riscv' ? 'bg-[#27272E] text-[#F0F0F2]' : 'text-[#A1A1AA] hover:text-[#F0F0F2]'
              }`}
            >
              AXM-Core RV32I
            </button>
            <button
              onClick={() => { setDesign('alu8'); setCursorCycle(0); }}
              className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap cursor-pointer ${
                design === 'alu8' ? 'bg-[#27272E] text-[#F0F0F2]' : 'text-[#A1A1AA] hover:text-[#F0F0F2]'
              }`}
            >
              Alu8 Core
            </button>
          </div>

          <div className="flex items-center bg-[#121214] p-0.5 rounded-md">
            {(['waveform', 'sv', 'vcd'] as const).map((t) => (
              <button
                key={t}
                onClick={() => setSubTab(t)}
                className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap cursor-pointer ${
                  subTab === t ? 'bg-[#E5A93C] text-[#121214]' : 'text-[#A1A1AA] hover:text-[#F0F0F2]'
                }`}
              >
                {t === 'waveform' ? 'Waveform' : t === 'sv' ? 'SystemVerilog' : 'VCD Trace'}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {subTab === 'waveform' && (
            <>
              <div className="flex items-center bg-[#121214] p-0.5 rounded-md mr-1">
                {(['hex', 'dec', 'bin'] as const).map((r) => (
                  <button
                    key={r}
                    onClick={() => setRadix(r)}
                    className={`px-2 py-1 text-xs uppercase rounded cursor-pointer ${
                      radix === r ? 'bg-[#27272E] text-[#F0F0F2]' : 'text-[#A1A1AA]'
                    }`}
                  >
                    {r}
                  </button>
                ))}
              </div>
              <button
                onClick={() => setColWidth((w) => Math.max(44, w - 12))}
                className="px-2 py-1 text-xs text-[#D4D4D8] bg-[#1E1E24] border border-[#32323A] rounded hover:bg-[#27272E] cursor-pointer"
              >
                Zoom Out
              </button>
              <button
                onClick={() => setColWidth((w) => Math.min(104, w + 12))}
                className="px-2 py-1 text-xs text-[#D4D4D8] bg-[#1E1E24] border border-[#32323A] rounded hover:bg-[#27272E] cursor-pointer"
              >
                Zoom In
              </button>
            </>
          )}
          <button
            onClick={() => downloadFile(sim.vcd, `${design}_trace.vcd`)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#F0F0F2] bg-[#1E1E24] border border-[#32323A] rounded-md hover:bg-[#27272E] whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export VCD
          </button>
          <button
            onClick={() => downloadFile(sim.sv, `${design}.sv`)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#F0F0F2] bg-[#1E1E24] border border-[#32323A] rounded-md hover:bg-[#27272E] whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export SV
          </button>
        </div>
      </div>

      {/* Main Content */}
      {subTab === 'waveform' ? (
        <div className="flex flex-col flex-1 min-h-0 overflow-auto p-5 gap-6">
          {/* Cycle Transport Controls */}
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-lg font-semibold text-[#F0F0F2]">{sim.title}</h2>
              <p className="text-xs text-[#A1A1AA] mt-0.5 tabular-nums">
                Clock {sim.clockFreq} · {sim.cycles.length} simulated cycles · Cursor at {activeSnap.timeNs} ns (cycle {activeSnap.cycle})
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setCursorCycle(0)}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs bg-[#18181B] border border-[#2B2B32] rounded-md text-[#D4D4D8] hover:text-[#F0F0F2] cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset
              </button>
              <button
                onClick={() => setCursorCycle((c) => Math.max(0, c - 1))}
                aria-label="Previous clock cycle"
                className="p-1.5 bg-[#18181B] border border-[#2B2B32] rounded-md text-[#D4D4D8] hover:text-[#F0F0F2] cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="text-xs font-mono text-[#E5A93C] min-w-[78px] text-center tabular-nums">
                Cycle {safeCursor} / {sim.cycles.length - 1}
              </span>
              <button
                onClick={() => setCursorCycle((c) => Math.min(sim.cycles.length - 1, c + 1))}
                aria-label="Next clock cycle"
                className="p-1.5 bg-[#18181B] border border-[#2B2B32] rounded-md text-[#D4D4D8] hover:text-[#F0F0F2] cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Interactive SVG Digital Waveform Viewer */}
          <div className="border border-[#27272E] rounded-lg bg-[#161619] overflow-hidden">
            <div className="flex overflow-x-auto">
              {/* Fixed Signal Name Column */}
              <div className="shrink-0 w-[196px] border-r border-[#27272E] bg-[#18181B]">
                <div className="h-8 px-3 flex items-center justify-between text-[11px] font-medium text-[#A1A1AA] border-b border-[#27272E]">
                  <span>Signal</span>
                  <span className="tabular-nums">@{activeSnap.timeNs}ns</span>
                </div>
                {sim.signals.map((sig) => (
                  <div
                    key={sig.name}
                    className="px-3 flex items-center justify-between border-b border-[#222228] last:border-b-0 font-mono text-xs"
                    style={{ height: waveHeight }}
                  >
                    <span className="text-[#F0F0F2] truncate">{sig.name}</span>
                    <span className="text-[#E5A93C] tabular-nums ml-2 shrink-0">
                      {formatVal(activeSnap.values[sig.name] ?? 0, sig.width)}
                    </span>
                  </div>
                ))}
              </div>

              {/* Scrollable Timeline SVG */}
              <div className="flex-1 overflow-x-auto">
                <svg
                  width={totalWidth}
                  height={32 + sim.signals.length * waveHeight}
                  className="block select-none"
                  role="img"
                  aria-label="Digital timing waveform diagram"
                >
                  {/* Time Header */}
                  <rect x={0} y={0} width={totalWidth} height={32} fill="#18181B" />
                  <line x1={0} y1={32} x2={totalWidth} y2={32} stroke="#27272E" strokeWidth={1} />
                  {sim.cycles.map((c, idx) => (
                    <g
                      key={c.cycle}
                      onClick={() => setCursorCycle(idx)}
                      style={{ cursor: 'pointer' }}
                    >
                      <rect
                        x={idx * colWidth}
                        y={0}
                        width={colWidth}
                        height={32}
                        fill={idx === safeCursor ? 'rgba(229, 169, 60, 0.14)' : 'transparent'}
                      />
                      <line x1={idx * colWidth} y1={0} x2={idx * colWidth} y2={32 + sim.signals.length * waveHeight} stroke="#222228" strokeWidth={1} />
                      <text
                        x={idx * colWidth + colWidth / 2}
                        y={20}
                        fill={idx === safeCursor ? '#E5A93C' : '#A1A1AA'}
                        fontSize={11}
                        fontFamily="JetBrains Mono, monospace"
                        textAnchor="middle"
                      >
                        {c.timeNs}ns
                      </text>
                    </g>
                  ))}

                  {/* Cursor vertical highlight */}
                  <rect
                    x={safeCursor * colWidth}
                    y={32}
                    width={colWidth}
                    height={sim.signals.length * waveHeight}
                    fill="rgba(229, 169, 60, 0.08)"
                    pointerEvents="none"
                  />

                  {/* Signal Rows */}
                  {sim.signals.map((sig, sIdx) => {
                    const top = 32 + sIdx * waveHeight;
                    const yHigh = top + 10;
                    const yLow = top + waveHeight - 10;
                    const yMid = top + waveHeight / 2;

                    return (
                      <g key={sig.name}>
                        <line x1={0} y1={top + waveHeight} x2={totalWidth} y2={top + waveHeight} stroke="#222228" strokeWidth={1} />
                        {sig.kind === 'clock' ? (
                          <path
                            d={sim.cycles
                              .map((_, idx) => {
                                const x0 = idx * colWidth;
                                const xMid = x0 + colWidth / 2;
                                const x1 = x0 + colWidth;
                                return `${idx === 0 ? `M ${x0} ${yLow}` : `L ${x0} ${yLow}`} L ${x0} ${yHigh} L ${xMid} ${yHigh} L ${xMid} ${yLow} L ${x1} ${yLow}`;
                              })
                              .join(' ')}
                            fill="none"
                            stroke="#4ADE80"
                            strokeWidth={1.75}
                          />
                        ) : sig.kind === 'bit' ? (
                          <path
                            d={sim.cycles
                              .map((c, idx) => {
                                const v = (c.values[sig.name] ?? 0) & 1;
                                const y = v ? yHigh : yLow;
                                const x0 = idx * colWidth;
                                const x1 = x0 + colWidth;
                                if (idx === 0) return `M ${x0} ${y} L ${x1} ${y}`;
                                const prevV = (sim.cycles[idx - 1].values[sig.name] ?? 0) & 1;
                                const prevY = prevV ? yHigh : yLow;
                                return prevY !== y ? `L ${x0} ${y} L ${x1} ${y}` : `L ${x1} ${y}`;
                              })
                              .join(' ')}
                            fill="none"
                            stroke={sig.name === 'zero' ? '#E5A93C' : '#60A5FA'}
                            strokeWidth={1.75}
                          />
                        ) : (
                          sim.cycles.map((c, idx) => {
                            const x0 = idx * colWidth;
                            const x1 = x0 + colWidth;
                            const pad = 4;
                            const val = c.values[sig.name] ?? 0;
                            const text = radix === 'dec'
                              ? String(val >>> 0)
                              : (val >>> 0).toString(16).toUpperCase().padStart(Math.min(4, Math.ceil(sig.width / 4)), '0');
                            return (
                              <g
                                key={idx}
                                onClick={() => setCursorCycle(idx)}
                                style={{ cursor: 'pointer' }}
                              >
                                <polygon
                                  points={`${x0},${yMid} ${x0 + pad},${yHigh} ${x1 - pad},${yHigh} ${x1},${yMid} ${x1 - pad},${yLow} ${x0 + pad},${yLow}`}
                                  fill={idx === safeCursor ? '#2A251B' : '#1E1E24'}
                                  stroke={idx === safeCursor ? '#E5A93C' : '#3F3F4A'}
                                  strokeWidth={1}
                                />
                                <text
                                  x={x0 + colWidth / 2}
                                  y={yMid + 4}
                                  fill={idx === safeCursor ? '#F8E2B3' : '#D4D4D8'}
                                  fontSize={10.5}
                                  fontFamily="JetBrains Mono, monospace"
                                  textAnchor="middle"
                                >
                                  {text.length > 6 ? text.slice(-6) : text}
                                </text>
                              </g>
                            );
                          })
                        )}
                      </g>
                    );
                  })}
                </svg>
              </div>
            </div>
          </div>

          {/* Active Cycle Decode & Register File Table */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div className="border border-[#27272E] rounded-lg bg-[#18181B] overflow-hidden">
              <div className="px-4 py-2.5 border-b border-[#27272E] flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[#F0F0F2]">Instruction & Execution Trace</h3>
                <span className="text-xs font-mono text-[#E5A93C] tabular-nums">{activeSnap.asm}</span>
              </div>
              <div className="max-h-[280px] overflow-auto">
                <table className="w-full text-xs font-mono tabular-nums">
                  <thead className="sticky top-0 bg-[#1C1C21] text-[#A1A1AA] border-b border-[#27272E]">
                    <tr>
                      <th className="text-left px-4 py-2 font-medium">Cycle</th>
                      <th className="text-left px-4 py-2 font-medium">Time</th>
                      <th className="text-left px-4 py-2 font-medium">Operation</th>
                      <th className="text-left px-4 py-2 font-medium">Result</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sim.cycles.map((c, idx) => (
                      <tr
                        key={c.cycle}
                        onClick={() => setCursorCycle(idx)}
                        className={`border-b border-[#222228] last:border-b-0 cursor-pointer transition-colors ${
                          idx === safeCursor ? 'bg-[#E5A93C]/12 text-[#F8E2B3]' : 'hover:bg-[#222228] text-[#D4D4D8]'
                        }`}
                      >
                        <td className="px-4 py-2">{c.cycle}</td>
                        <td className="px-4 py-2 text-[#A1A1AA]">{c.timeNs}ns</td>
                        <td className="px-4 py-2">{c.asm}</td>
                        <td className="px-4 py-2 text-[#A1A1AA]">{c.note}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {design === 'riscv' && activeSnap.regs ? (
              <div className="border border-[#27272E] rounded-lg bg-[#18181B] overflow-hidden">
                <div className="px-4 py-2.5 border-b border-[#27272E] flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-[#F0F0F2]">RV32I Register File</h3>
                  <span className="text-xs text-[#A1A1AA] tabular-nums">x0 hardwired 0</span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-px bg-[#222228]">
                  {activeSnap.regs.map((val, rIdx) => (
                    <div key={rIdx} className="bg-[#18181B] px-3 py-2.5 font-mono text-xs tabular-nums">
                      <div className="text-[#A1A1AA]">x{rIdx}</div>
                      <div className={`mt-0.5 ${val !== 0 ? 'text-[#E5A93C] font-medium' : 'text-[#71717A]'}`}>
                        {formatVal(val, 32)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="border border-[#27272E] rounded-lg bg-[#18181B] p-4 flex flex-col justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-[#F0F0F2]">Alu8 Verification Summary</h3>
                  <p className="text-xs text-[#A1A1AA] mt-2 leading-relaxed">
                    Combinational opcode table verified across ADD (0b00), SUB (0b01), AND (0b10), and OR (0b11) with
                    8-bit modular wraparound and synchronous zero-flag detection.
                  </p>
                </div>
                <div className="grid grid-cols-3 gap-4 mt-4 pt-4 border-t border-[#27272E] font-mono text-xs tabular-nums">
                  <div>
                    <div className="text-[#A1A1AA]">Operand A</div>
                    <div className="text-[#F0F0F2] text-sm mt-1">{formatVal(activeSnap.values['a[7:0]'] ?? 0, 8)}</div>
                  </div>
                  <div>
                    <div className="text-[#A1A1AA]">Operand B</div>
                    <div className="text-[#F0F0F2] text-sm mt-1">{formatVal(activeSnap.values['b[7:0]'] ?? 0, 8)}</div>
                  </div>
                  <div>
                    <div className="text-[#A1A1AA]">Output Y</div>
                    <div className="text-[#E5A93C] text-sm mt-1">{formatVal(activeSnap.values['y[7:0]'] ?? 0, 8)}</div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="flex flex-col flex-1 min-h-0 p-5">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold text-[#F0F0F2]">
              {subTab === 'sv' ? `${design}.sv — Synthesizable SystemVerilog` : `${design}_trace.vcd — IEEE 1364 Waveform Dump`}
            </h3>
            <button
              onClick={() => handleCopy(subTab === 'sv' ? sim.sv : sim.vcd)}
              className="inline-flex items-center gap-1.5 px-3 py-1 text-xs text-[#D4D4D8] bg-[#18181B] border border-[#2B2B32] rounded hover:bg-[#222228] cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-[#4ADE80]" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <pre className="flex-1 overflow-auto p-4 rounded-lg bg-[#161619] border border-[#27272E] font-mono text-[13px] leading-6 text-[#E4E4E7] whitespace-pre">
            {subTab === 'sv' ? sim.sv : sim.vcd}
          </pre>
        </div>
      )}
    </div>
  );
};
