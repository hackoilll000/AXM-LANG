/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useMemo, useState } from 'react';
import { AXM_EXAMPLES, AxmExample } from './axm/examples';
import { compileAxm } from './axm/compiler';
import { CompilerView } from './components/CompilerView';
import { SimulatorView } from './components/SimulatorView';
import { PreviewView } from './components/PreviewView';
import { SpecsView } from './components/SpecsView';
import { TestsView } from './components/TestsView';

type ActiveSection = 'compiler' | 'simulator' | 'preview' | 'specs' | 'tests';

const NAV_ITEMS: Array<{ id: ActiveSection; label: string }> = [
  { id: 'compiler', label: 'Compiler' },
  { id: 'simulator', label: 'Simulator' },
  { id: 'preview', label: 'Preview' },
  { id: 'specs', label: 'Specs' },
  { id: 'tests', label: 'Tests' },
];

export default function App() {
  const [section, setSection] = useState<ActiveSection>('compiler');
  const [selectedExample, setSelectedExample] = useState<AxmExample>(AXM_EXAMPLES[0]);
  const [source, setSource] = useState<string>(AXM_EXAMPLES[0].source);
  const [toml, setToml] = useState<string>(AXM_EXAMPLES[0].toml);
  const [buildNonce, setBuildNonce] = useState(0);

  const output = useMemo(() => {
    // Include buildNonce so "Run Build" visibly re-runs the full pipeline on demand
    void buildNonce;
    return compileAxm(source, toml, selectedExample.fileName);
  }, [source, toml, selectedExample.fileName, buildNonce]);

  const handleSelectExample = (ex: AxmExample) => {
    setSelectedExample(ex);
    setSource(ex.source);
    setToml(ex.toml);
    setSection('compiler');
  };

  const handleRunBuild = () => {
    setBuildNonce((n) => n + 1);
    setSection('compiler');
  };

  return (
    <div className="h-screen flex flex-col bg-[#121214] text-[#F0F0F2] overflow-hidden">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="flex items-center justify-between gap-8 px-5 h-14 border-b border-[#27272E] bg-[#141417] shrink-0">
        {/* Zone 1: Single-element wordmark */}
        <button
          onClick={() => setSection('compiler')}
          className="text-base font-semibold tracking-tight text-[#F0F0F2] whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A93C] rounded"
          style={{ fontFamily: 'var(--font-display)' }}
        >
          AXM Workbench
        </button>

        {/* Zone 2: 5 single-line text navigation tabs */}
        <nav className="flex items-center gap-6 overflow-x-auto" aria-label="Primary workspace navigation">
          {NAV_ITEMS.map((item) => {
            const active = section === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setSection(item.id)}
                className={`relative py-4 text-sm font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer focus-visible:outline-none ${
                  active ? 'text-[#F0F0F2]' : 'text-[#A1A1AA] hover:text-[#F0F0F2]'
                }`}
              >
                {item.label}
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute bottom-0 left-0 right-0 h-[2px] bg-[#E5A93C]"
                  />
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: 1 primary action button */}
        <button
          onClick={handleRunBuild}
          className="px-4 py-2 text-xs font-semibold bg-[#E5A93C] text-[#121214] rounded-md hover:bg-[#F0BA54] transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F8E2B3]"
        >
          Run Build
        </button>
      </header>

      {/* Main Viewport */}
      <main className="flex-1 min-h-0 overflow-hidden">
        {section === 'compiler' && (
          <CompilerView
            selectedExample={selectedExample}
            onSelectExample={handleSelectExample}
            source={source}
            onChangeSource={setSource}
            toml={toml}
            onChangeToml={setToml}
            output={output}
            onOpenPreview={() => setSection('preview')}
            onOpenSimulator={() => setSection('simulator')}
          />
        )}
        {section === 'simulator' && <SimulatorView />}
        {section === 'preview' && <PreviewView selectedExample={selectedExample} output={output} />}
        {section === 'specs' && <SpecsView />}
        {section === 'tests' && <TestsView />}
      </main>
    </div>
  );
}
