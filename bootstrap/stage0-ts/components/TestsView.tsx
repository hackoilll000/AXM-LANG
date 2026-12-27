import React, { useMemo, useState } from 'react';
import { Play, Search, CheckCircle2, XCircle } from 'lucide-react';
import { TestCaseResult, runAllAxmTests } from '../axm/tests';

export const TestsView: React.FC = () => {
  const [results, setResults] = useState<TestCaseResult[]>(() => runAllAxmTests());
  const [category, setCategory] = useState<string>('All');
  const [query, setQuery] = useState('');

  const categories = useMemo(
    () => ['All', ...Array.from(new Set(results.map((r) => r.category)))],
    [results]
  );

  const filtered = useMemo(() => {
    return results.filter((r) => {
      if (category !== 'All' && r.category !== category) return false;
      if (query.trim() && !r.name.toLowerCase().includes(query.toLowerCase()) && !r.category.toLowerCase().includes(query.toLowerCase())) {
        return false;
      }
      return true;
    });
  }, [results, category, query]);

  const passedCount = results.filter((r) => r.passed).length;
  const failedCount = results.length - passedCount;
  const totalMs = results.reduce((acc, r) => acc + r.durationMs, 0);

  return (
    <div className="flex flex-col h-full bg-[#121214]">
      <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-3 border-b border-[#27272E] bg-[#161619]">
        <div className="flex items-center gap-4 text-xs tabular-nums">
          <span className="text-sm font-semibold text-[#F0F0F2]">Automated Verification Suite</span>
          <span className="text-[#4ADE80] font-medium">{passedCount} passed</span>
          <span aria-hidden="true" className="text-[#5E5E6A]">·</span>
          <span className={failedCount > 0 ? 'text-[#F87171] font-medium' : 'text-[#A1A1AA]'}>{failedCount} failed</span>
          <span aria-hidden="true" className="text-[#5E5E6A]">·</span>
          <span className="text-[#A1A1AA]">{results.length} total</span>
          <span aria-hidden="true" className="text-[#5E5E6A]">·</span>
          <span className="text-[#A1A1AA]">{totalMs.toFixed(1)} ms</span>
        </div>

        <button
          onClick={() => setResults(runAllAxmTests())}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium bg-[#E5A93C] text-[#121214] rounded-md hover:bg-[#F0BA54] transition-colors whitespace-nowrap cursor-pointer"
        >
          <Play className="w-3.5 h-3.5" />
          Run Tests
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 border-b border-[#27272E] bg-[#141417]">
        <div className="flex items-center gap-1 flex-wrap">
          {categories.map((cat) => (
            <button
              key={cat}
              onClick={() => setCategory(cat)}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                category === cat
                  ? 'bg-[#27272E] text-[#F0F0F2]'
                  : 'text-[#A1A1AA] hover:text-[#F0F0F2] hover:bg-[#1E1E24]'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="w-3.5 h-3.5 text-[#71717A] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter tests..."
            className="w-full bg-[#18181B] border border-[#2B2B32] rounded-md pl-8 pr-3 py-1.5 text-xs text-[#F0F0F2] placeholder:text-[#71717A] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#E5A93C]"
          />
        </div>
      </div>

      <div className="flex-1 overflow-auto p-5">
        <div className="border border-[#27272E] rounded-lg overflow-hidden bg-[#18181B]">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-[#1C1C21] text-[#A1A1AA] border-b border-[#27272E]">
              <tr>
                <th className="text-left px-4 py-2.5 font-medium w-12">#</th>
                <th className="text-left px-4 py-2.5 font-medium w-28">Suite</th>
                <th className="text-left px-4 py-2.5 font-medium">Test Case</th>
                <th className="text-left px-4 py-2.5 font-medium w-24">Result</th>
                <th className="text-right px-4 py-2.5 font-medium w-20">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#222228] tabular-nums">
              {filtered.map((r) => (
                <tr key={r.id} className="hover:bg-[#202026]">
                  <td className="px-4 py-2.5 font-mono text-[#71717A]">{r.id}</td>
                  <td className="px-4 py-2.5 text-[#A1A1AA]">{r.category}</td>
                  <td className="px-4 py-2.5 text-[#F0F0F2]">
                    {r.name}
                    {!r.passed && r.detail && (
                      <div className="text-[#F87171] font-mono mt-0.5">{r.detail}</div>
                    )}
                  </td>
                  <td className="px-4 py-2.5">
                    <span className={`inline-flex items-center gap-1.5 font-medium ${r.passed ? 'text-[#4ADE80]' : 'text-[#F87171]'}`}>
                      {r.passed ? <CheckCircle2 className="w-3.5 h-3.5" /> : <XCircle className="w-3.5 h-3.5" />}
                      {r.passed ? 'Pass' : 'Fail'}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono text-[#A1A1AA]">{r.durationMs.toFixed(2)}ms</td>
                </tr>
              ))}
            </tbody>
          </table>
          {filtered.length === 0 && (
            <div className="p-8 text-center text-sm text-[#A1A1AA]">No tests match the current filter.</div>
          )}
        </div>
      </div>
    </div>
  );
};
