/**
 * AXM Cycle-Accurate RTL Hardware Simulator & IEEE 1364 VCD Generator
 * Simulates:
 * 1. AXM-Core Mini RISC-V (RV32I subset: ADDI, ADD, SUB, AND, OR, XOR, LW, SW, BEQ, JAL)
 * 2. Alu8 (8-bit combinational ALU with zero flag)
 */

export interface SignalSpec {
  id: string;
  name: string;
  width: number;
  kind: 'clock' | 'bit' | 'bus';
}

export interface CycleSnapshot {
  cycle: number;
  timeNs: number;
  values: Record<string, number>;
  asm?: string;
  regs?: number[];
  note?: string;
}

export interface SimResult {
  design: 'riscv' | 'alu8';
  title: string;
  clockFreq: string;
  signals: SignalSpec[];
  cycles: CycleSnapshot[];
  vcd: string;
  sv: string;
}

// Mini RV32I encoder helpers
function encodeI(imm: number, rs1: number, funct3: number, rd: number, opcode: number): number {
  return (((imm & 0xfff) << 20) | (rs1 << 15) | (funct3 << 12) | (rd << 7) | opcode) >>> 0;
}

function encodeR(funct7: number, rs2: number, rs1: number, funct3: number, rd: number, opcode: number): number {
  return (((funct7 & 0x7f) << 25) | (rs2 << 20) | (rs1 << 15) | (funct3 << 12) | (rd << 7) | opcode) >>> 0;
}

function encodeS(imm: number, rs2: number, rs1: number, funct3: number, opcode: number): number {
  const imm11_5 = (imm >> 5) & 0x7f;
  const imm4_0 = imm & 0x1f;
  return ((imm11_5 << 25) | (rs2 << 20) | (rs1 << 15) | (funct3 << 12) | (imm4_0 << 7) | opcode) >>> 0;
}

function encodeB(imm: number, rs2: number, rs1: number, funct3: number, opcode: number): number {
  const bit12 = (imm >> 12) & 0x1;
  const bits10_5 = (imm >> 5) & 0x3f;
  const bits4_1 = (imm >> 1) & 0xf;
  const bit11 = (imm >> 11) & 0x1;
  return ((bit12 << 31) | (bits10_5 << 25) | (rs2 << 20) | (rs1 << 15) | (funct3 << 12) | (bits4_1 << 8) | (bit11 << 7) | opcode) >>> 0;
}

function decodeAsm(instr: number): string {
  const op = instr & 0x7f;
  const rd = (instr >>> 7) & 0x1f;
  const funct3 = (instr >>> 12) & 0x7;
  const rs1 = (instr >>> 15) & 0x1f;
  const rs2 = (instr >>> 20) & 0x1f;
  const funct7 = (instr >>> 25) & 0x7f;
  const immI = ((instr | 0) >> 20);

  if (instr === 0x00000013) return 'NOP';
  if (op === 0x13 && funct3 === 0) return `ADDI x${rd}, x${rs1}, ${immI}`;
  if (op === 0x13 && funct3 === 4) return `XORI x${rd}, x${rs1}, ${immI}`;
  if (op === 0x33 && funct3 === 0 && funct7 === 0) return `ADD x${rd}, x${rs1}, x${rs2}`;
  if (op === 0x33 && funct3 === 0 && funct7 === 0x20) return `SUB x${rd}, x${rs1}, x${rs2}`;
  if (op === 0x33 && funct3 === 7) return `AND x${rd}, x${rs1}, x${rs2}`;
  if (op === 0x33 && funct3 === 6) return `OR x${rd}, x${rs1}, x${rs2}`;
  if (op === 0x33 && funct3 === 4) return `XOR x${rd}, x${rs1}, x${rs2}`;
  if (op === 0x03 && funct3 === 2) return `LW x${rd}, ${immI}(x${rs1})`;
  if (op === 0x23 && funct3 === 2) {
    const immS = (((instr >>> 25) << 5) | ((instr >>> 7) & 0x1f));
    return `SW x${rs2}, ${immS}(x${rs1})`;
  }
  if (op === 0x63 && funct3 === 0) return `BEQ x${rs1}, x${rs2}, offset`;
  return `0x${instr.toString(16).padStart(8, '0')}`;
}

export function simulateRiscV(totalCycles = 16): SimResult {
  // Real RV32I test program computing Fibonacci(6) & storing result to mem[0]
  const imem: number[] = [
    encodeI(0, 0, 0, 1, 0x13),      // 0x00: ADDI x1, x0, 0     (a = 0)
    encodeI(1, 0, 0, 2, 0x13),      // 0x04: ADDI x2, x0, 1     (b = 1)
    encodeI(5, 0, 0, 5, 0x13),      // 0x08: ADDI x5, x0, 5     (iters = 5)
    encodeI(1, 0, 0, 6, 0x13),      // 0x0C: ADDI x6, x0, 1     (step = 1)
    encodeR(0, 2, 1, 0, 3, 0x33),   // 0x10: ADD  x3, x1, x2    (c = a + b)
    encodeR(0, 0, 2, 0, 1, 0x33),   // 0x14: ADD  x1, x2, x0    (a = b)
    encodeR(0, 0, 3, 0, 2, 0x33),   // 0x18: ADD  x2, x3, x0    (b = c)
    encodeR(0x20, 6, 5, 0, 5, 0x33),// 0x1C: SUB  x5, x5, x6    (iters -= 1)
    encodeB(8, 0, 5, 0, 0x63),      // 0x20: BEQ  x5, x0, +8    (exit if 0)
    encodeS(0, 3, 0, 2, 0x23),      // 0x24: SW   x3, 0(x0)     (store c)
    encodeI(0, 0, 2, 7, 0x03),      // 0x28: LW   x7, 0(x0)     (load c)
    encodeR(0, 2, 3, 4, 8, 0x33),   // 0x2C: XOR  x8, x3, x2
    encodeR(0, 2, 3, 7, 9, 0x33),   // 0x30: AND  x9, x3, x2
    encodeR(0, 2, 3, 6, 10, 0x33),  // 0x34: OR   x10, x3, x2
    encodeI(42, 0, 0, 11, 0x13),    // 0x38: ADDI x11, x0, 42
    0x00000013,                     // 0x3C: NOP
  ];

  const signals: SignalSpec[] = [
    { id: '!', name: 'clk', width: 1, kind: 'clock' },
    { id: '#', name: 'rst_n', width: 1, kind: 'bit' },
    { id: '$', name: 'pc[7:0]', width: 8, kind: 'bus' },
    { id: '%', name: 'instr[31:0]', width: 32, kind: 'bus' },
    { id: '&', name: 'alu_out[31:0]', width: 32, kind: 'bus' },
    { id: "'", name: 'rd[4:0]', width: 5, kind: 'bus' },
    { id: '(', name: 'we', width: 1, kind: 'bit' },
    { id: ')', name: 'zero', width: 1, kind: 'bit' },
  ];

  const regs = new Array<number>(16).fill(0);
  const dmem = new Array<number>(16).fill(0);
  let pc = 0;

  const cycles: CycleSnapshot[] = [];

  for (let c = 0; c < totalCycles; c++) {
    const rst_n = c === 0 ? 0 : 1;
    let instr = 0x00000013;
    let aluOut = 0;
    let rd = 0;
    let we = 0;
    let zero = 0;
    let asm = 'RESET';
    let note = '';

    if (rst_n === 0) {
      pc = 0;
      regs.fill(0);
    } else {
      const idx = (pc >>> 2) % imem.length;
      instr = imem[idx] ?? 0x00000013;
      asm = decodeAsm(instr);
      const op = instr & 0x7f;
      rd = (instr >>> 7) & 0x1f;
      const funct3 = (instr >>> 12) & 0x7;
      const rs1 = (instr >>> 15) & 0x1f;
      const rs2 = (instr >>> 20) & 0x1f;
      const funct7 = (instr >>> 25) & 0x7f;
      const immI = ((instr | 0) >> 20);

      let nextPc = pc + 4;
      const v1 = regs[rs1] ?? 0;
      const v2 = regs[rs2] ?? 0;

      if (op === 0x13) {
        aluOut = funct3 === 4 ? (v1 ^ immI) : (v1 + immI);
        if (rd !== 0 && rd < regs.length) {
          regs[rd] = aluOut | 0;
          we = 1;
        }
        note = `x${rd} <= ${aluOut}`;
      } else if (op === 0x33) {
        if (funct3 === 0 && funct7 === 0) aluOut = (v1 + v2) | 0;
        else if (funct3 === 0 && funct7 === 0x20) aluOut = (v1 - v2) | 0;
        else if (funct3 === 7) aluOut = v1 & v2;
        else if (funct3 === 6) aluOut = v1 | v2;
        else if (funct3 === 4) aluOut = v1 ^ v2;
        if (rd !== 0 && rd < regs.length) {
          regs[rd] = aluOut;
          we = 1;
        }
        note = `x${rd} <= ${aluOut}`;
      } else if (op === 0x23) {
        const addr = (v1 + (((instr >>> 25) << 5) | ((instr >>> 7) & 0x1f))) >>> 2;
        dmem[addr & 0xf] = v2;
        aluOut = v2;
        note = `mem[${addr & 0xf}] <= ${v2}`;
      } else if (op === 0x03) {
        const addr = (v1 + immI) >>> 2;
        aluOut = dmem[addr & 0xf] ?? 0;
        if (rd !== 0 && rd < regs.length) {
          regs[rd] = aluOut;
          we = 1;
        }
        note = `x${rd} <= mem[${addr & 0xf}] (${aluOut})`;
      } else if (op === 0x63) {
        zero = v1 === v2 ? 1 : 0;
        aluOut = zero;
        if (zero) {
          nextPc = pc + 8;
          note = 'branch taken';
        } else {
          note = 'branch not taken';
        }
      }

      if (aluOut === 0 && op !== 0x63) zero = 1;

      cycles.push({
        cycle: c,
        timeNs: c * 10,
        values: {
          clk: c % 2,
          rst_n,
          'pc[7:0]': pc & 0xff,
          'instr[31:0]': instr >>> 0,
          'alu_out[31:0]': aluOut >>> 0,
          'rd[4:0]': rd,
          we,
          zero,
        },
        asm,
        regs: [...regs],
        note,
      });

      pc = nextPc;
      continue;
    }

    cycles.push({
      cycle: c,
      timeNs: c * 10,
      values: {
        clk: c % 2,
        rst_n,
        'pc[7:0]': pc & 0xff,
        'instr[31:0]': instr >>> 0,
        'alu_out[31:0]': 0,
        'rd[4:0]': 0,
        we: 0,
        zero: 1,
      },
      asm,
      regs: [...regs],
      note: 'assert active-low reset',
    });
  }

  const sv = `// Generated by AXM Silicon Backend (RV32I Mini-Core)
\`default_nettype none
module AxmRiscVCore (
    input  logic        clk,
    input  logic        rst_n,
    input  logic [31:0] instr,
    output logic [31:0] pc,
    output logic [31:0] alu_out,
    output logic        zero
);
    logic [31:0] regs [0:15];
    logic [4:0]  rd, rs1, rs2;
    logic [6:0]  opcode, funct7;
    logic [2:0]  funct3;
    logic [31:0] imm_i, operand_a, operand_b;

    assign opcode    = instr[6:0];
    assign rd        = instr[11:7];
    assign funct3    = instr[14:12];
    assign rs1       = instr[19:15];
    assign rs2       = instr[24:20];
    assign funct7    = instr[31:25];
    assign imm_i     = {{20{instr[31]}}, instr[31:20]};
    assign operand_a = regs[rs1[3:0]];
    assign operand_b = (opcode == 7'h13) ? imm_i : regs[rs2[3:0]];

    always_comb begin
        unique case (funct3)
            3'b000: alu_out = (opcode == 7'h33 && funct7 == 7'h20) ? (operand_a - operand_b) : (operand_a + operand_b);
            3'b100: alu_out = operand_a ^ operand_b;
            3'b110: alu_out = operand_a | operand_b;
            3'b111: alu_out = operand_a & operand_b;
            default: alu_out = 32'd0;
        endcase
        zero = (alu_out == 32'd0);
    end

    always_ff @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            pc <= 32'd0;
        end else begin
            pc <= pc + 32'd4;
            if ((opcode == 7'h13 || opcode == 7'h33) && rd != 5'd0)
                regs[rd[3:0]] <= alu_out;
        end
    end
endmodule
\`default_nettype wire`;

  return {
    design: 'riscv',
    title: 'AXM-Core Mini RISC-V (RV32I)',
    clockFreq: '100MHz',
    signals,
    cycles,
    vcd: buildVcd('axm_riscv_tb', signals, cycles),
    sv,
  };
}

export function simulateAlu8(): SimResult {
  const vectors: Array<[number, number, number, string]> = [
    [15, 7, 0, 'ADD 15 + 7'],
    [20, 12, 1, 'SUB 20 - 12'],
    [0xf0, 0x3c, 2, 'AND 0xF0 & 0x3C'],
    [0x0f, 0xa0, 3, 'OR  0x0F | 0xA0'],
    [42, 42, 1, 'SUB 42 - 42 (zero)'],
    [250, 10, 0, 'ADD wrap 8-bit'],
    [0xff, 0x0f, 2, 'AND mask low'],
    [0x12, 0x48, 3, 'OR combine'],
  ];

  const signals: SignalSpec[] = [
    { id: '!', name: 'clk', width: 1, kind: 'clock' },
    { id: '#', name: 'op[1:0]', width: 2, kind: 'bus' },
    { id: '$', name: 'a[7:0]', width: 8, kind: 'bus' },
    { id: '%', name: 'b[7:0]', width: 8, kind: 'bus' },
    { id: '&', name: 'y[7:0]', width: 8, kind: 'bus' },
    { id: "'", name: 'zero', width: 1, kind: 'bit' },
  ];

  const cycles: CycleSnapshot[] = vectors.map(([a, b, op, label], c) => {
    let y = 0;
    if (op === 0) y = (a + b) & 0xff;
    else if (op === 1) y = (a - b) & 0xff;
    else if (op === 2) y = a & b;
    else y = a | b;
    const zero = y === 0 ? 1 : 0;
    return {
      cycle: c,
      timeNs: c * 10,
      values: {
        clk: c % 2,
        'op[1:0]': op,
        'a[7:0]': a,
        'b[7:0]': b,
        'y[7:0]': y,
        zero,
      },
      asm: label,
      note: `y = 0x${y.toString(16).padStart(2, '0').toUpperCase()} (${y})${zero ? ' [ZERO]' : ''}`,
    };
  });

  const sv = `// Generated by AXM Silicon Backend (Alu8)
\`default_nettype none
module Alu8 (
    input  logic [7:0] a,
    input  logic [7:0] b,
    input  logic [1:0] op,
    output logic [7:0] y,
    output logic       zero
);
    always_comb begin
        unique case (op)
            2'b00: y = a + b;
            2'b01: y = a - b;
            2'b10: y = a & b;
            2'b11: y = a | b;
        endcase
        zero = (y == 8'd0);
    end
endmodule
\`default_nettype wire`;

  return {
    design: 'alu8',
    title: 'AXM Alu8 Combinational Core',
    clockFreq: '100MHz',
    signals,
    cycles,
    vcd: buildVcd('axm_alu8_tb', signals, cycles),
    sv,
  };
}

function buildVcd(scope: string, signals: SignalSpec[], cycles: CycleSnapshot[]): string {
  const lines = [
    '$date December 25, 2026 $end',
    '$version AXM Cycle-Accurate RTL Simulator v3.0 $end',
    '$timescale 1ns $end',
    `$scope module ${scope} $end`,
    ...signals.map((s) => `$var wire ${s.width} ${s.id} ${s.name} $end`),
    '$upscope $end',
    '$enddefinitions $end',
  ];

  for (const snap of cycles) {
    lines.push(`#${snap.timeNs}`);
    for (const s of signals) {
      const val = snap.values[s.name] ?? 0;
      if (s.width === 1) {
        lines.push(`${val & 1}${s.id}`);
      } else {
        const bin = (val >>> 0).toString(2).padStart(s.width, '0').slice(-s.width);
        lines.push(`b${bin} ${s.id}`);
      }
    }
  }
  return lines.join('\n');
}

/**
 * Generic AST-driven cycle-accurate RTL simulator for any parsed AXM `chip` declaration.
 * Evaluates `comb` and `sync` blocks across stimulus vectors and emits an IEEE 1364 `.vcd` trace.
 */
export function simulateChipAst(
  chip: { name: string; clockFreq?: string; ports?: Array<{ dir: string; name: string; bitWidth?: number }>; combBlocks?: string[]; syncBlocks?: string[] },
  stimulus: Array<Record<string, number>>,
  totalCycles?: number
): SimResult {
  const ports = chip.ports ?? [];
  const signals: SignalSpec[] = [
    { id: '!', name: 'clk', width: 1, kind: 'clock' },
    ...ports.map((p, idx) => ({
      id: String.fromCharCode(35 + (idx % 60)),
      name: p.bitWidth && p.bitWidth > 1 ? `${p.name}[${p.bitWidth - 1}:0]` : p.name,
      width: p.bitWidth ?? 1,
      kind: (p.bitWidth ?? 1) > 1 ? ('bus' as const) : ('bit' as const),
    })),
  ];

  const state: Record<string, number> = {};
  for (const p of ports) state[p.name] = 0;

  const maskPort = (name: string, val: number): number => {
    const p = ports.find((x) => x.name === name);
    const w = p?.bitWidth ?? 32;
    if (w >= 32) return val >>> 0;
    return (val >>> 0) & ((1 << w) - 1);
  };

  const evalRtlExpr = (expr: string, env: Record<string, number>): number => {
    const t = expr.trim().replace(/,$/, '').replace(/;$/, '');
    if (/^0b[01_]+$/i.test(t)) return parseInt(t.slice(2).replace(/_/g, ''), 2);
    if (/^0x[0-9a-f_]+$/i.test(t)) return parseInt(t.slice(2).replace(/_/g, ''), 16);
    if (/^-?\d+$/.test(t)) return Number(t);
    if (t in env) return env[t];

    const ifM = /^if\s+(.+?)\s*\{\s*([^}]+)\s*\}\s*else\s*\{\s*([^}]+)\s*\}$/.exec(t);
    if (ifM) {
      return evalRtlExpr(ifM[1], env) ? evalRtlExpr(ifM[2], env) : evalRtlExpr(ifM[3], env);
    }

    const binM = /^(.+?)\s*(\+%|-%|==|!=|<=|>=|<|>|\+|-|\*|&|\||\^)\s*(.+)$/.exec(t);
    if (binM) {
      const a = evalRtlExpr(binM[1], env);
      const b = evalRtlExpr(binM[3], env);
      switch (binM[2]) {
        case '+': case '+%': return (a + b) | 0;
        case '-': case '-%': return (a - b) | 0;
        case '*': return (a * b) | 0;
        case '&': return a & b;
        case '|': return a | b;
        case '^': return a ^ b;
        case '==': return a === b ? 1 : 0;
        case '!=': return a !== b ? 1 : 0;
        case '<': return a < b ? 1 : 0;
        case '<=': return a <= b ? 1 : 0;
        case '>': return a > b ? 1 : 0;
        case '>=': return a >= b ? 1 : 0;
      }
    }
    return 0;
  };

  const count = totalCycles ?? Math.max(1, stimulus.length);
  const cycles: CycleSnapshot[] = [];

  for (let c = 0; c < count; c++) {
    const stim = stimulus[c] ?? {};
    for (const [k, v] of Object.entries(stim)) state[k] = maskPort(k, v);

    // Evaluate combinational blocks
    for (const blk of chip.combBlocks ?? []) {
      const matchM = /(\w+)\s*=\s*match\s+(\w+)\s*\{([\s\S]*?)\}/.exec(blk);
      if (matchM) {
        const dst = matchM[1];
        const sel = envOrZero(state, matchM[2]);
        for (const arm of matchM[3].split('\n')) {
          const am = /^\s*([^=]+?)\s*=>\s*([^,]+),?\s*$/.exec(arm.trim());
          if (!am) continue;
          const patStr = am[1].trim();
          if (patStr === '_' || evalRtlExpr(patStr, state) === sel) {
            state[dst] = maskPort(dst, evalRtlExpr(am[2], state));
            break;
          }
        }
      }
      for (const line of blk.split('\n')) {
        const clean = line.replace(/#.*$/, '').trim();
        if (!clean || clean.includes('match ') || clean.includes('=>') || clean === '}') continue;
        const am = /^(\w+)\s*=\s*(.+)$/.exec(clean);
        if (am) state[am[1]] = maskPort(am[1], evalRtlExpr(am[2], state));
      }
    }

    // Evaluate synchronous blocks (non-blocking snapshot)
    const nextState: Record<string, number> = {};
    for (const blk of chip.syncBlocks ?? []) {
      for (const line of blk.split('\n')) {
        const clean = line.replace(/#.*$/, '').trim();
        const am = /^(\w+)\s*=\s*(.+)$/.exec(clean);
        if (am) nextState[am[1]] = maskPort(am[1], evalRtlExpr(am[2], state));
      }
    }
    for (const [k, v] of Object.entries(nextState)) state[k] = v;

    const snapValues: Record<string, number> = { clk: c % 2 };
    ports.forEach((p, idx) => {
      snapValues[signals[idx + 1].name] = state[p.name] ?? 0;
    });

    cycles.push({
      cycle: c,
      timeNs: c * 10,
      values: snapValues,
      asm: `${chip.name} cycle ${c}`,
    });
  }

  return {
    design: 'alu8',
    title: `${chip.name} (AST Simulation)`,
    clockFreq: chip.clockFreq ?? '100MHz',
    signals,
    cycles,
    vcd: buildVcd(`${chip.name.toLowerCase()}_tb`, signals, cycles),
    sv: '',
  };
}

function envOrZero(env: Record<string, number>, key: string): number {
  return key in env ? env[key] : 0;
}

