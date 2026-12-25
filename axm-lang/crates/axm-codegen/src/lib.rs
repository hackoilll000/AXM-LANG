//! Multi-target Code Generators & Execution VM for AXM v4.0 (`axm-codegen`).

pub mod c11;
pub mod sv;
pub mod vm;
pub mod web;
pub mod wgsl;

pub use c11::emit_c11;
pub use sv::emit_system_verilog;
pub use vm::{run_module, Value};
pub use web::emit_web_html;
pub use wgsl::emit_wgsl;

#[cfg(test)]
mod tests {
    use super::*;
    use axm_parser::parse;

    #[test]
    fn emits_valid_c11_with_secret_stack_buffer_and_sha256() {
        let src = r#"
pub fn main() -> i32 {
  let key: Secret<str> = "super-secret"
  let digest = sha256("abc")
  let ok = ct_eq(key, "super-secret")
  io.print("digest={digest} ok={ok}")
  return 0
}
"#;
        let parsed = parse(src, "sec.axm");
        assert!(parsed.diagnostics.is_empty());
        let c = emit_c11(&parsed.module);
        assert!(c.contains("char key[] = \"super-secret\";"));
        assert!(c.contains("axm_secure_zero(key, sizeof(key));"));
        assert!(c.contains("axm_sha256_hex(\"abc\", digest);"));
        assert!(c.contains("axm_ct_eq(key, \"super-secret\")"));
    }

    #[test]
    fn emits_deduped_web_html_with_signal_binding() {
        let src = r#"
theme Dark { bg: #101012, accent: #00d4ff }
view Counter {
  state count: i32 = 0
  heading "Count: {count}"
  button "Inc"
}
"#;
        let parsed = parse(src, "counter.axm");
        let html = emit_web_html(&parsed.module);
        assert!(html.contains("<title>Counter</title>"));
        assert_eq!(html.matches("--axm-bg:").count(), 1);
        assert!(html.contains("const count = axmSignal(0);"));
        assert!(html.contains("<span data-axm-bind=\"count\"></span>"));
    }

    #[test]
    fn emits_valid_wgsl_and_system_verilog() {
        let wgsl_src = r#"
@kernel
fn saxpy(a: f32, v: vec3) -> vec3 {
  let out = v
  return out
}
"#;
        let wp = parse(wgsl_src, "k.axm");
        let wgsl = emit_wgsl(&wp.module);
        assert!(wgsl.contains("@compute @workgroup_size(64)"));
        assert!(wgsl.contains("v: vec3<f32>"));
        assert!(wgsl.contains("-> vec3<f32>"));

        let sv_path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../examples/06_axm_riscv_cpu.axm");
        let sv_src = std::fs::read_to_string(sv_path).expect("riscv example");
        let sp = parse(&sv_src, "cpu.axm");
        let sv = emit_system_verilog(&sp.module);
        assert!(sv.contains("module Alu8"));
        assert!(sv.contains("module AxmRiscVCore"));
        assert!(sv.contains("always_comb begin"));
        assert!(sv.contains("always_ff @(posedge clk) begin"));
        assert!(sv.contains("? 1 : 0;"));
    }

    #[test]
    fn vm_runs_crypto_and_arithmetic() {
        let src = r#"
pub fn add(a: i32, b: i32) -> i32 {
  return a + b
}
pub fn main() -> i32 {
  let sum = add(19, 23)
  let h = sha256("abc")
  let ok = ct_eq("axm", "axm")
  io.print("sum={sum} ok={ok} h={h}")
  return 0
}
"#;
        let parsed = parse(src, "vm.axm");
        let mut out = Vec::new();
        let code = run_module(&parsed.module, &mut out).expect("vm run ok");
        assert_eq!(code, 0);
        let text = String::from_utf8(out).expect("utf8");
        assert!(text.contains("sum=42"));
        assert!(text.contains("ok=true"));
        assert!(text.contains("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"));
    }
}
