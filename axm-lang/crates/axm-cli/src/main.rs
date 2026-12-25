//! Native AXM-LANG v4.0 CLI Toolchain (`axm`).
//!
//! Creator: AYUSH MONDAL (YT: TRB FIREOPS)
//! License: Apache-2.0

use axm_codegen::{emit_c11, emit_system_verilog, emit_web_html, emit_wgsl, run_module};
use axm_crypto::{chacha20_poly1305_seal, hmac_sha256, sha256_hex};
use axm_diag::{render_human, render_json, Severity};
use axm_ir::{format_ir, lower_module, optimize_module};
use axm_manifest::{parse_axm_toml, Manifest};
use axm_parser::parse;
use axm_sema::{analyze, SemaOptions};
use std::env;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::Instant;

fn usage() {
    eprintln!(
        "AXM-LANG v4.0 Native Compiler Toolchain (AYUSH MONDAL · YT: TRB FIREOPS)\n\
Usage:\n\
  axm check <file.axm> [--format=human|json]\n\
  axm build <file.axm> [--target=c11|web|wgsl|sv|ir] [--opt=0|1|2] [--out=<path>]\n\
  axm run   <file.axm>\n\
  axm ir    <file.axm> [--opt=0|1|2]\n\
  axm bench\n\
  axm version"
    );
}

fn load_manifest_near(file: &Path) -> Manifest {
    let candidates = [
        file.parent().map(|p| p.join("axm.toml")),
        Some(PathBuf::from("axm.toml")),
    ];
    for c in candidates.into_iter().flatten() {
        if let Ok(raw) = fs::read_to_string(&c) {
            let parsed = parse_axm_toml(&raw, &c.display().to_string());
            if !parsed
                .diagnostics
                .iter()
                .any(|d| d.severity == Severity::Error)
            {
                return parsed.manifest;
            }
        }
    }
    Manifest::default()
}

fn flag_value(args: &[String], prefix: &str) -> Option<String> {
    args.iter()
        .find_map(|a| a.strip_prefix(prefix).map(ToOwned::to_owned))
}

fn cmd_check(file: &str, args: &[String]) -> ExitCode {
    let source = match fs::read_to_string(file) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("error: cannot read '{file}': {e}");
            return ExitCode::FAILURE;
        }
    };
    let manifest = load_manifest_near(Path::new(file));
    let parsed = parse(&source, file);
    let mut diags = parsed.diagnostics;

    let base_dir = Path::new(file).parent().unwrap_or_else(|| Path::new("."));
    let exists = |rel: &str| base_dir.join(rel).exists() || Path::new(rel).exists();
    let report = analyze(
        &parsed.module,
        &manifest,
        &source,
        &SemaOptions {
            file_exists: Some(&exists),
        },
    );
    diags.extend(report.diagnostics);

    let json = flag_value(args, "--format=").as_deref() == Some("json");
    if json {
        println!("{}", render_json(&diags));
    } else {
        print!("{}", render_human(&diags, &source, true));
        println!(
            "Checked {file}: {} contract(s) verified, {} hw check(s), caps=[{}]",
            report.verified_contracts,
            report.hardware_checks,
            report.capabilities_used.join(", ")
        );
    }

    if diags.iter().any(|d| d.severity == Severity::Error) {
        ExitCode::FAILURE
    } else {
        ExitCode::SUCCESS
    }
}

fn cmd_build(file: &str, args: &[String]) -> ExitCode {
    let source = match fs::read_to_string(file) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("error: cannot read '{file}': {e}");
            return ExitCode::FAILURE;
        }
    };
    let target = flag_value(args, "--target=").unwrap_or_else(|| "c11".to_string());
    let opt_level: u8 = flag_value(args, "--opt=")
        .and_then(|v| v.parse().ok())
        .unwrap_or(2);
    let out_path = flag_value(args, "--out=");

    let manifest = load_manifest_near(Path::new(file));
    let parsed = parse(&source, file);
    if parsed
        .diagnostics
        .iter()
        .any(|d| d.severity == Severity::Error)
    {
        print!("{}", render_human(&parsed.diagnostics, &source, true));
        return ExitCode::FAILURE;
    }
    let report = analyze(&parsed.module, &manifest, &source, &SemaOptions::default());
    if !report.passed {
        print!("{}", render_human(&report.diagnostics, &source, true));
        return ExitCode::FAILURE;
    }

    let rendered = match target.as_str() {
        "c11" => emit_c11(&parsed.module),
        "web" | "html" => emit_web_html(&parsed.module),
        "wgsl" => emit_wgsl(&parsed.module),
        "sv" | "verilog" => emit_system_verilog(&parsed.module),
        "ir" => {
            let mut ir = lower_module(&parsed.module);
            let stats = optimize_module(&mut ir, opt_level);
            format!(
                "; opt=-O{opt_level} before={} after={} folded={} egraph={} cse={} dce={} ct_barriers={}\n{}",
                stats.insts_before,
                stats.insts_after,
                stats.folded_constants,
                stats.egraph_rewrites,
                stats.cse_eliminated,
                stats.dead_removed,
                stats.crypto_barriers_preserved,
                format_ir(&ir)
            )
        }
        other => {
            eprintln!("error: unknown target '{other}' (expected c11|web|wgsl|sv|ir)");
            return ExitCode::FAILURE;
        }
    };

    if let Some(dest) = out_path {
        if let Err(e) = fs::write(&dest, &rendered) {
            eprintln!("error: failed to write '{dest}': {e}");
            return ExitCode::FAILURE;
        }
        println!("Built {file} -> {dest} (target={target}, opt=-O{opt_level}, {} bytes)", rendered.len());
    } else {
        print!("{rendered}");
    }
    ExitCode::SUCCESS
}

fn cmd_run(file: &str) -> ExitCode {
    let source = match fs::read_to_string(file) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("error: cannot read '{file}': {e}");
            return ExitCode::FAILURE;
        }
    };
    let manifest = load_manifest_near(Path::new(file));
    let parsed = parse(&source, file);
    if parsed
        .diagnostics
        .iter()
        .any(|d| d.severity == Severity::Error)
    {
        print!("{}", render_human(&parsed.diagnostics, &source, true));
        return ExitCode::FAILURE;
    }
    let report = analyze(&parsed.module, &manifest, &source, &SemaOptions::default());
    if !report.passed {
        print!("{}", render_human(&report.diagnostics, &source, true));
        return ExitCode::FAILURE;
    }
    let mut stdout = io::stdout().lock();
    match run_module(&parsed.module, &mut stdout) {
        Ok(code) => {
            let _ = stdout.flush();
            if code == 0 {
                ExitCode::SUCCESS
            } else {
                ExitCode::from((code & 0xff) as u8)
            }
        }
        Err(err) => {
            eprintln!("runtime error: {err}");
            ExitCode::FAILURE
        }
    }
}

fn cmd_ir(file: &str, args: &[String]) -> ExitCode {
    let mut build_args = vec!["--target=ir".to_string()];
    build_args.extend(args.iter().cloned());
    cmd_build(file, &build_args)
}

fn cmd_bench() -> ExitCode {
    let payload = vec![0x5au8; 1024];
    let key = [0x42u8; 32];
    let nonce = [0x07u8; 12];
    let iters = 2000usize;

    let t0 = Instant::now();
    let mut last_hex = String::new();
    for _ in 0..iters {
        last_hex = sha256_hex(&payload);
    }
    let sha_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let sha_mbps = ((payload.len() * iters) as f64 / (1024.0 * 1024.0)) / (sha_ms / 1000.0).max(1e-9);

    let t1 = Instant::now();
    let mut mac_acc = 0u8;
    for _ in 0..iters {
        let m = hmac_sha256(&key, &payload);
        mac_acc ^= m[0];
    }
    let hmac_ms = t1.elapsed().as_secs_f64() * 1000.0;

    let t2 = Instant::now();
    let mut tag_acc = 0u8;
    for _ in 0..iters {
        let (_ct, tag) = chacha20_poly1305_seal(&key, &nonce, b"axm-aad", &payload);
        tag_acc ^= tag[0];
    }
    let aead_ms = t2.elapsed().as_secs_f64() * 1000.0;
    let aead_mbps =
        ((payload.len() * iters) as f64 / (1024.0 * 1024.0)) / (aead_ms / 1000.0).max(1e-9);

    println!("AXM-LANG v4.0 Native Benchmark ({iters} x 1 KiB payload)");
    println!(
        "  SHA-256 (FIPS 180-4)      : {:7.2} ms  ({:6.2} MiB/s)  sample={}..",
        sha_ms,
        sha_mbps,
        &last_hex[..12]
    );
    println!(
        "  HMAC-SHA256 (RFC 2104)    : {:7.2} ms  acc=0x{mac_acc:02x}",
        hmac_ms
    );
    println!(
        "  ChaCha20-Poly1305 (AEAD)  : {:7.2} ms  ({:6.2} MiB/s)  acc=0x{tag_acc:02x}",
        aead_ms, aead_mbps
    );
    ExitCode::SUCCESS
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.is_empty() {
        usage();
        return ExitCode::FAILURE;
    }
    match args[0].as_str() {
        "version" | "--version" | "-V" => {
            println!("axm 4.0.0 (native Rust workspace, zero external crates, unsafe forbidden)");
            println!("Created by AYUSH MONDAL (YT: TRB FIREOPS) · License: Apache-2.0");
            ExitCode::SUCCESS
        }
        "check" if args.len() >= 2 => cmd_check(&args[1], &args[2..]),
        "build" if args.len() >= 2 => cmd_build(&args[1], &args[2..]),
        "run" if args.len() >= 2 => cmd_run(&args[1]),
        "ir" if args.len() >= 2 => cmd_ir(&args[1], &args[2..]),
        "bench" => cmd_bench(),
        _ => {
            usage();
            ExitCode::FAILURE
        }
    }
}
