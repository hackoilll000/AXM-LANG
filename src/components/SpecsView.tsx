import React, { useState } from 'react';
import { Copy, Check, Download, FileText } from 'lucide-react';
import { MILESTONE_1_FILES, MILESTONE_ROADMAP, REPO_TREE } from '../axm/milestoneFiles';

export const SpecsView: React.FC = () => {
  const [selectedPath, setSelectedPath] = useState(MILESTONE_1_FILES[0].path);
  const [showRoadmap, setShowRoadmap] = useState(false);
  const [copied, setCopied] = useState(false);

  const activeFile = MILESTONE_1_FILES.find((f) => f.path === selectedPath) ?? MILESTONE_1_FILES[0];

  const handleCopy = async (content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Ignore
    }
  };

  const handleDownload = (name: string, content: string) => {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name.split('/').pop() ?? 'axm-file.txt';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[280px_1fr] h-full min-h-0">
      {/* Left Sidebar: Directory Tree & Milestone 1 Files */}
      <aside className="border-b lg:border-b-0 lg:border-r border-[#27272E] bg-[#161619] overflow-y-auto p-4 space-y-5">
        <div>
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-xs font-semibold text-[#D4D4D8]">Milestone 1 Files</h2>
            <button
              onClick={() => setShowRoadmap((v) => !v)}
              className="text-xs text-[#E5A93C] hover:underline cursor-pointer"
            >
              {showRoadmap ? 'View Files' : 'Roadmap'}
            </button>
          </div>
          <nav className="space-y-1">
            {MILESTONE_1_FILES.map((file) => {
              const active = !showRoadmap && file.path === selectedPath;
              return (
                <button
                  key={file.path}
                  onClick={() => { setShowRoadmap(false); setSelectedPath(file.path); }}
                  className={`w-full flex items-center gap-2 px-2.5 py-2 text-left text-xs font-mono rounded-md transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#27272E] text-[#F0F0F2]'
                      : 'text-[#A1A1AA] hover:text-[#F0F0F2] hover:bg-[#1E1E24]'
                  }`}
                >
                  <FileText className="w-3.5 h-3.5 shrink-0 text-[#71717A]" />
                  <span className="truncate">{file.path}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="pt-4 border-t border-[#27272E]">
          <h3 className="text-xs font-semibold text-[#D4D4D8] mb-2">axm-lang/ Layout</h3>
          <pre className="text-[11px] leading-5 font-mono text-[#A1A1AA] whitespace-pre overflow-x-auto">
            {REPO_TREE}
          </pre>
        </div>
      </aside>

      {/* Right Pane: Full File Content OR 10-Milestone Roadmap */}
      <section className="flex flex-col min-h-0 bg-[#121214]">
        {showRoadmap ? (
          <div className="flex-1 overflow-auto p-6">
            <div className="max-w-4xl">
              <h2 className="text-xl font-semibold text-[#F0F0F2]">10-Milestone Implementation Roadmap</h2>
              <p className="text-xs text-[#A1A1AA] mt-1 mb-5">
                Milestone 1 repository files are included in full here alongside the live TypeScript compiler, simulator, and all 6 flagship examples.
              </p>
              <div className="border border-[#27272E] rounded-lg overflow-hidden bg-[#18181B]">
                <table className="w-full text-sm">
                  <thead className="bg-[#1C1C21] text-[#A1A1AA] text-xs border-b border-[#27272E]">
                    <tr>
                      <th className="text-left px-4 py-2.5 font-medium">No.</th>
                      <th className="text-left px-4 py-2.5 font-medium">Milestone</th>
                      <th className="text-left px-4 py-2.5 font-medium">Deliverables</th>
                      <th className="text-left px-4 py-2.5 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#222228]">
                    {MILESTONE_ROADMAP.map((m) => (
                      <tr key={m.num}>
                        <td className="px-4 py-3 font-mono text-xs text-[#A1A1AA] tabular-nums">{String(m.num).padStart(2, '0')}</td>
                        <td className="px-4 py-3 font-medium text-[#F0F0F2] text-xs whitespace-nowrap">{m.title}</td>
                        <td className="px-4 py-3 text-xs text-[#A1A1AA]">{m.scope}</td>
                        <td className="px-4 py-3 text-xs font-medium text-[#4ADE80] whitespace-nowrap">{m.status}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-3 border-b border-[#27272E] bg-[#161619]">
              <div className="min-w-0">
                <h2 className="text-sm font-mono font-medium text-[#F0F0F2] truncate">{activeFile.path}</h2>
                <p className="text-xs text-[#A1A1AA] mt-0.5 truncate">{activeFile.description}</p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={() => handleCopy(activeFile.content)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs bg-[#1E1E24] border border-[#32323A] text-[#F0F0F2] rounded-md hover:bg-[#27272E] cursor-pointer"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-[#4ADE80]" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? 'Copied' : 'Copy'}
                </button>
                <button
                  onClick={() => handleDownload(activeFile.path, activeFile.content)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs bg-[#E5A93C] text-[#121214] font-medium rounded-md hover:bg-[#F0BA54] cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-auto p-6">
              <pre className="max-w-5xl text-[13px] leading-6 font-mono text-[#E4E4E7] whitespace-pre-wrap break-words">
                {activeFile.content}
              </pre>
            </div>
          </>
        )}
      </section>
    </div>
  );
};
