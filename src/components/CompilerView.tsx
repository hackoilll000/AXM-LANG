import React, { useMemo, useState } from 'react';
import { Copy, Check, Download, RotateCcw, AlignLeft, AlertCircle, CheckCircle2, Info, ShieldCheck } from 'lucide-react';
import { CompileOutput } from '../axm/compiler';
import { AXM_EXAMPLES, AxmExample } from '../axm/examples';
import { formatDiagnosticsHuman, formatDiagnosticsJson } from '../axm/diagnostics';
import { formatAxm } from '../axm/codegen';

type OutputTab = 'diagnostics' | 'blueprint' | 'ir' | 'c11' | 'wgsl' | 'sv' | 'vm' | 'lock';
type EditorPane = 'source' | 'manifest';

interface CompilerViewProps {
  selectedExample: AxmExample;
  onSelectExample: (ex: AxmExample) => void;
  source: string;
  onChangeSource: (val: string) => void;
  toml: string;
  onChangeToml: (val: string) => void;
  output: CompileOutput;
  onOpenPreview: () => void;
  onOpenSimulator: () => void;
}

export const CompilerView: React.FC<CompilerViewProps> = ({
  selectedExample,
  onSelectExample,
  source,
  onChangeSource,
  toml,
  onChangeToml,
  output,
  onOpenPreview,
  onOpenSimulator,
}) => {
  const [editorPane, setEditorPane] = useState<EditorPane>('source');
  const [outTab, setOutTab] = useState<OutputTab>('diagnostics');
  const [diagFormat, setDiagFormat] = useState<'human' | 'json'>('human');
  const [irMode, setIrMode] = useState<'opt' | 'raw'>('opt');
  const [copied, setCopied] = useState(false);

  const errorCount = useMemo(() => output.diagnostics.filter((d) => d.severity === 'error').length, [output.diagnostics]);
  const warnCount = useMemo(() => output.diagnostics.filter((d) => d.severity === 'warning').length, [output.diagnostics]);
  const proofCount = useMemo(() => output.diagnostics.filter((d) => d.severity === 'proof').length, [output.diagnostics]);

  const activeEditorText = editorPane === 'source' ? source : toml;
  const editorLines = useMemo(() => activeEditorText.split('\n'), [activeEditorText]);

  const errorLineSet = useMemo(() => {
    const s = new Set<number>();
    const targetFile = editorPane === 'source' ? selectedExample.fileName : 'axm.toml';
    for (const d of output.diagnostics) {
      if (d.severity === 'error' && d.span.file === targetFile) s.add(d.span.line);
    }
    return s;
  }, [output.diagnostics, editorPane, selectedExample.fileName]);

  const activeOutputText = useMemo(() => {
    switch (outTab) {
      case 'diagnostics':
        return diagFormat === 'json'
          ? formatDiagnosticsJson(output.diagnostics)
          : formatDiagnosticsHuman(output.diagnostics, source);
      case 'blueprint':
        return output.ast.expandedCode;
      case 'ir':
        return irMode === 'opt' ? output.ir.optText : output.ir.rawText;
      case 'c11':
        return output.c11;
      case 'wgsl':
        return output.wgsl;
      case 'sv':
        return output.sv;
      case 'vm':
        return [
          'Standard Output:',
          ...output.vm.stdout.map((l) => `  ${l}`),
          '',
          `Return Value: ${output.vm.returnValue ?? 'void'}`,
          `Executed Steps: ${output.vm.steps}`,
          '',
          'Register Bytecode:',
          ...output.vm.bytecode.map((l) => `  ${l}`),
        ].join('\n');
      case 'lock':
        return output.lockfile;
    }
  }, [outTab, diagFormat, irMode, output, source]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(activeOutputText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard unavailable in sandbox
    }
  };

  const handleDownload = () => {
    const extMap: Record<OutputTab, string> = {
      diagnostics: diagFormat === 'json' ? 'json' : 'txt',
      blueprint: 'expanded.axm',
      ir: 'axm-ir',
      c11: 'c',
      wgsl: 'wgsl',
      sv: 'sv',
      vm: 'txt',
      lock: 'lock',
    };
    const blob = new Blob([activeOutputText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${selectedExample.fileName.replace('.axm', '')}.${extMap[outTab]}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleFormat = () => {
    if (editorPane === 'source') onChangeSource(formatAxm(source));
  };

  const handleReset = () => {
    onChangeSource(selectedExample.source);
    onChangeToml(selectedExample.toml);
  };

  const outTabs: Array<{ id: OutputTab; label: string }> = [
    { id: 'diagnostics', label: `Diagnostics${errorCount > 0 ? ` (${errorCount})` : ''}` },
    { id: 'blueprint', label: 'Blueprint' },
    { id: 'ir', label: 'AXM-IR' },
    { id: 'c11', label: 'C11' },
    { id: 'wgsl', label: 'WGSL' },
    { id: 'sv', label: 'SystemVerilog' },
    { id: 'vm', label: 'VM Run' },
    { id: 'lock', label: 'axm.lock' },
  ];

  return (
    <div className="flex flex-col h-full">
      {/* Example & Compile Summary Strip */}
      <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-3 border-b border-[#27272E] bg-[#161619]">
        <div className="flex items-center gap-3 min-w-0">
          <label htmlFor="axm-example-select" className="text-xs font-medium text-[#A1A1AA] whitespace-nowrap shrink-0">
            Program
          </label>
          <select
            id="axm-example-select"
            value={selectedExample.id}
            onChange={(e) => {
              const ex = AXM_EXAMPLES.find((x) => x.id === e.target.value);
              if (ex) onSelectExample(ex);
            }}
            className="bg-[#1E1E24] border border-[#32323A] text-[#F0F0F2] text-sm rounded-md px-3 py-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A93C]"
          >
            {AXM_EXAMPLES.map((ex) => (
              <option key={ex.id} value={ex.id}>
                {ex.title} — {ex.domain}
              </option>
            ))}
          </select>
          <span className="hidden xl:inline text-xs text-[#A1A1AA] truncate max-w-md">
            {selectedExample.description}
          </span>
        </div>

        <div className="flex items-center gap-4 text-xs text-[#A1A1AA] tabular-nums shrink-0">
          <span className={errorCount > 0 ? 'text-[#F87171] font-medium' : 'text-[#4ADE80] font-medium'}>
            {errorCount === 0 ? 'Passed' : `${errorCount} Error${errorCount > 1 ? 's' : ''}`}
          </span>
          <span aria-hidden="true">·</span>
          <span>{warnCount} warn</span>
          <span aria-hidden="true">·</span>
          <span>{proofCount} proof</span>
          <span aria-hidden="true">·</span>
          <span>{output.ast.decls.length} decls</span>
          <span aria-hidden="true">·</span>
          <span>{output.compileMs.toFixed(1)} ms</span>
          {selectedExample.id === 'riscv_cpu' && (
            <button
              onClick={onOpenSimulator}
              className="ml-2 text-xs font-medium text-[#E5A93C] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
            >
              Open Waveform Sim
            </button>
          )}
          {(selectedExample.id === 'futuresafe' || selectedExample.id === 'web_fullstack' || selectedExample.id === 'arcade_game') && (
            <button
              onClick={onOpenPreview}
              className="ml-2 text-xs font-medium text-[#E5A93C] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
            >
              Open Live Preview
            </button>
          )}
        </div>
      </div>

      {/* Main Split Editor / Output Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-2 flex-1 min-h-0">
        {/* Left: Code & Manifest Editor */}
        <section className="flex flex-col border-b lg:border-b-0 lg:border-r border-[#27272E] min-h-[420px] lg:min-h-0">
          <div className="flex items-center justify-between gap-2 px-4 py-2 border-b border-[#27272E] bg-[#18181B]">
            <div className="flex items-center gap-1 bg-[#121214] p-0.5 rounded-md">
              <button
                onClick={() => setEditorPane('source')}
                className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  editorPane === 'source'
                    ? 'bg-[#27272E] text-[#F0F0F2]'
                    : 'text-[#A1A1AA] hover:text-[#F0F0F2]'
                }`}
              >
                {selectedExample.fileName}
              </button>
              <button
                onClick={() => setEditorPane('manifest')}
                className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  editorPane === 'manifest'
                    ? 'bg-[#27272E] text-[#F0F0F2]'
                    : 'text-[#A1A1AA] hover:text-[#F0F0F2]'
                }`}
              >
                axm.toml
              </button>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {editorPane === 'source' && (
                <button
                  onClick={handleFormat}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs text-[#D4D4D8] hover:text-[#F0F0F2] hover:bg-[#27272E] rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  title="Format AXM source"
                >
                  <AlignLeft className="w-3.5 h-3.5" />
                  Format
                </button>
              )}
              <button
                onClick={handleReset}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs text-[#D4D4D8] hover:text-[#F0F0F2] hover:bg-[#27272E] rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                title="Reset to original example"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset
              </button>
            </div>
          </div>

          <div className="relative flex flex-1 min-h-0 bg-[#121214] overflow-auto">
            {/* Line Number Gutter */}
            <div
              aria-hidden="true"
              className="select-none py-4 px-3 text-right font-mono text-[13px] leading-6 text-[#5E5E6A] bg-[#141417] border-r border-[#222228] tabular-nums shrink-0"
            >
              {editorLines.map((_, i) => (
                <div
                  key={i}
                  className={errorLineSet.has(i + 1) ? 'text-[#F87171] font-semibold' : ''}
                >
                  {i + 1}
                </div>
              ))}
            </div>
            <textarea
              spellCheck={false}
              aria-label={editorPane === 'source' ? 'AXM source code editor' : 'axm.toml manifest editor'}
              value={activeEditorText}
              onChange={(e) =>
                editorPane === 'source' ? onChangeSource(e.target.value) : onChangeToml(e.target.value)
              }
              className="code-input flex-1 w-full min-h-[360px] py-4 px-4 bg-transparent text-[#F0F0F2] text-[13px] leading-6 resize-none focus:outline-none whitespace-pre overflow-x-auto"
            />
          </div>

          {/* Real Security & Capabilities Summary Footer for Active Build */}
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 border-t border-[#27272E] bg-[#161619] text-xs text-[#A1A1AA]">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[#D4D4D8] font-medium">Capabilities:</span>
              <span>
                {output.sema.capabilitiesUsed.length > 0
                  ? output.sema.capabilitiesUsed.join(' · ')
                  : 'none (pure sandbox)'}
              </span>
            </div>
            <div className="flex items-center gap-3 tabular-nums">
              <span>Secrets tracked: {output.sema.taintedBindings.length}</span>
              <span aria-hidden="true">·</span>
              <span>Tokens: {output.tokens.length - 1}</span>
            </div>
          </div>
        </section>

        {/* Right: Multi-Target Output & Verifier Panel */}
        <section className="flex flex-col min-h-[420px] lg:min-h-0 bg-[#141417]">
          <div className="flex items-center justify-between gap-2 px-4 py-2 border-b border-[#27272E] bg-[#18181B] overflow-x-auto">
            <div className="flex items-center gap-1 shrink-0" role="tablist" aria-label="Compiler output targets">
              {outTabs.map((t) => (
                <button
                  key={t.id}
                  role="tab"
                  aria-selected={outTab === t.id}
                  onClick={() => setOutTab(t.id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    outTab === t.id
                      ? 'bg-[#E5A93C] text-[#121214]'
                      : 'text-[#A1A1AA] hover:text-[#F0F0F2] hover:bg-[#27272E]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {outTab === 'diagnostics' && (
                <div className="flex items-center bg-[#121214] p-0.5 rounded-md mr-1">
                  <button
                    onClick={() => setDiagFormat('human')}
                    className={`px-2 py-0.5 text-xs rounded cursor-pointer ${
                      diagFormat === 'human' ? 'bg-[#27272E] text-[#F0F0F2]' : 'text-[#A1A1AA]'
                    }`}
                  >
                    Human
                  </button>
                  <button
                    onClick={() => setDiagFormat('json')}
                    className={`px-2 py-0.5 text-xs rounded cursor-pointer ${
                      diagFormat === 'json' ? 'bg-[#27272E] text-[#F0F0F2]' : 'text-[#A1A1AA]'
                    }`}
                  >
                    JSON
                  </button>
                </div>
              )}
              {outTab === 'ir' && (
                <div className="flex items-center bg-[#121214] p-0.5 rounded-md mr-1">
                  <button
                    onClick={() => setIrMode('opt')}
                    className={`px-2 py-0.5 text-xs rounded cursor-pointer ${
                      irMode === 'opt' ? 'bg-[#27272E] text-[#F0F0F2]' : 'text-[#A1A1AA]'
                    }`}
                  >
                    Optimized
                  </button>
                  <button
                    onClick={() => setIrMode('raw')}
                    className={`px-2 py-0.5 text-xs rounded cursor-pointer ${
                      irMode === 'raw' ? 'bg-[#27272E] text-[#F0F0F2]' : 'text-[#A1A1AA]'
                    }`}
                  >
                    Raw SSA
                  </button>
                </div>
              )}
              <button
                onClick={handleCopy}
                className="inline-flex items-center gap-1 px-2 py-1 text-xs text-[#D4D4D8] hover:text-[#F0F0F2] hover:bg-[#27272E] rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                title="Copy output"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-[#4ADE80]" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? 'Copied' : 'Copy'}
              </button>
              <button
                onClick={handleDownload}
                className="inline-flex items-center gap-1 px-2 py-1 text-xs text-[#D4D4D8] hover:text-[#F0F0F2] hover:bg-[#27272E] rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                title="Download output file"
              >
                <Download className="w-3.5 h-3.5" />
                Save
              </button>
            </div>
          </div>

          {/* Contextual Stats Strip for IR Optimizer */}
          {outTab === 'ir' && (
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1 px-4 py-2.5 border-b border-[#27272E] bg-[#161619] text-xs text-[#A1A1AA] tabular-nums">
              <span>IR Ops: <strong className="text-[#F0F0F2] font-medium">{output.ir.stats.instructionsBefore} → {output.ir.stats.instructionsAfter}</strong></span>
              <span>Folded Constants: <strong className="text-[#F0F0F2] font-medium">{output.ir.stats.constantsFolded}</strong></span>
              <span>E-Graph Rewrites: <strong className="text-[#E5A93C] font-medium">{output.ir.stats.egraphRewrites}</strong></span>
              <span>Dead Removed: <strong className="text-[#F0F0F2] font-medium">{output.ir.stats.deadRemoved}</strong></span>
              <span>Stack Promoted: <strong className="text-[#F0F0F2] font-medium">{output.ir.stats.stackPromoted}</strong></span>
              <span>Auto-GPU Loops: <strong className="text-[#E5A93C] font-medium">{output.ir.stats.autoGpuOffloads}</strong></span>
            </div>
          )}

          {/* Diagnostics Structured Cards (when Human view) OR Raw Output */}
          <div className="flex-1 overflow-auto p-4">
            {outTab === 'diagnostics' && diagFormat === 'human' ? (
              <div className="space-y-3">
                {output.diagnostics.length === 0 ? (
                  <div className="flex items-start gap-3 p-4 rounded-lg bg-[#18181B] border border-[#27272E]">
                    <CheckCircle2 className="w-5 h-5 text-[#4ADE80] shrink-0 mt-0.5" />
                    <div>
                      <p className="text-sm font-medium text-[#F0F0F2]">All checks passed with zero errors</p>
                      <p className="text-xs text-[#A1A1AA] mt-1">
                        Types, capability sandbox, Secret taint tracking, contracts, and hardware rules verified cleanly.
                      </p>
                    </div>
                  </div>
                ) : (
                  output.diagnostics.map((d, idx) => {
                    const isErr = d.severity === 'error';
                    const isWarn = d.severity === 'warning';
                    const isProof = d.severity === 'proof';
                    const Icon = isErr ? AlertCircle : isProof ? ShieldCheck : Info;
                    const colorClass = isErr
                      ? 'text-[#F87171]'
                      : isWarn
                      ? 'text-[#E5A93C]'
                      : isProof
                      ? 'text-[#4ADE80]'
                      : 'text-[#60A5FA]';
                    return (
                      <div key={idx} className="p-4 rounded-lg bg-[#18181B] border border-[#27272E] space-y-2">
                        <div className="flex items-center gap-2 text-xs">
                          <Icon className={`w-4 h-4 shrink-0 ${colorClass}`} />
                          <span className={`font-semibold uppercase ${colorClass}`}>{d.severity}</span>
                          <span className="font-mono text-[#D4D4D8]">{d.code}</span>
                          <span aria-hidden="true" className="text-[#5E5E6A]">·</span>
                          <span className="font-mono text-[#A1A1AA] tabular-nums">
                            {d.span.file}:{d.span.line}:{d.span.column}
                          </span>
                        </div>
                        <p className="text-sm text-[#F0F0F2] leading-relaxed">{d.message}</p>
                        {d.securityTrace && d.securityTrace.length > 0 && (
                          <div className="pt-1 space-y-1 text-xs font-mono text-[#A1A1AA]">
                            {d.securityTrace.map((st, sIdx) => (
                              <div key={sIdx}>↳ {st}</div>
                            ))}
                          </div>
                        )}
                        {d.hint && (
                          <p className="text-xs text-[#D4D4D8] pt-1">
                            <span className="text-[#A1A1AA]">Hint: </span>{d.hint}
                          </p>
                        )}
                        {d.autoFixPatch && (
                          <div className="pt-1 text-xs font-mono text-[#E5A93C]">
                            Auto-fix: {d.autoFixPatch.replacement}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            ) : (
              <pre className="text-[13px] leading-6 font-mono text-[#E4E4E7] whitespace-pre overflow-x-auto">
                {activeOutputText}
              </pre>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
