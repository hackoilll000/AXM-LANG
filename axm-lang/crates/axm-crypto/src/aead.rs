//! Pure-Rust RFC 8439 ChaCha20-Poly1305 AEAD (`axm-crypto`).
//!
//! Zero unsafe code, zero external crates, verified against RFC 8439 Section 2.8.2.

use crate::ct_eq;

/// Poly1305 authentication tag length in bytes.
pub const TAG_LEN: usize = 16;

#[inline]
fn quarter_round(state: &mut [u32; 16], a: usize, b: usize, c: usize, d: usize) {
    state[a] = state[a].wrapping_add(state[b]);
    state[d] ^= state[a];
    state[d] = state[d].rotate_left(16);

    state[c] = state[c].wrapping_add(state[d]);
    state[b] ^= state[c];
    state[b] = state[b].rotate_left(12);

    state[a] = state[a].wrapping_add(state[b]);
    state[d] ^= state[a];
    state[d] = state[d].rotate_left(8);

    state[c] = state[c].wrapping_add(state[d]);
    state[b] ^= state[c];
    state[b] = state[b].rotate_left(7);
}

#[inline]
fn load_le_u32(src: &[u8]) -> u32 {
    u32::from_le_bytes([src[0], src[1], src[2], src[3]])
}

/// Computes a single 64-byte ChaCha20 keystream block per RFC 8439 Section 2.3.
pub fn chacha20_block(key: &[u8; 32], counter: u32, nonce: &[u8; 12]) -> [u8; 64] {
    let mut initial = [0u32; 16];
    initial[0] = 0x6170_7865;
    initial[1] = 0x3320_646e;
    initial[2] = 0x7962_2d32;
    initial[3] = 0x6b20_6574;
    for i in 0..8 {
        initial[4 + i] = load_le_u32(&key[i * 4..i * 4 + 4]);
    }
    initial[12] = counter;
    initial[13] = load_le_u32(&nonce[0..4]);
    initial[14] = load_le_u32(&nonce[4..8]);
    initial[15] = load_le_u32(&nonce[8..12]);

    let mut working = initial;
    for _ in 0..10 {
        quarter_round(&mut working, 0, 4, 8, 12);
        quarter_round(&mut working, 1, 5, 9, 13);
        quarter_round(&mut working, 2, 6, 10, 14);
        quarter_round(&mut working, 3, 7, 11, 15);
        quarter_round(&mut working, 0, 5, 10, 15);
        quarter_round(&mut working, 1, 6, 11, 12);
        quarter_round(&mut working, 2, 7, 8, 13);
        quarter_round(&mut working, 3, 4, 9, 14);
    }

    let mut out = [0u8; 64];
    for i in 0..16 {
        let word = working[i].wrapping_add(initial[i]).to_le_bytes();
        out[i * 4..i * 4 + 4].copy_from_slice(&word);
    }
    out
}

/// Applies the ChaCha20 keystream XOR to `data` in place.
pub fn chacha20_xor(key: &[u8; 32], initial_counter: u32, nonce: &[u8; 12], data: &mut [u8]) {
    let mut counter = initial_counter;
    for chunk in data.chunks_mut(64) {
        let block = chacha20_block(key, counter, nonce);
        for (dst, &ks) in chunk.iter_mut().zip(block.iter()) {
            *dst ^= ks;
        }
        counter = counter.wrapping_add(1);
    }
}

/// Computes the 16-byte Poly1305 MAC per RFC 8439 Section 2.5 using 26-bit limbs.
pub fn poly1305_mac(key: &[u8; 32], msg: &[u8]) -> [u8; TAG_LEN] {
    // Clamp r (RFC 8439 Section 2.5.1)
    let r0 = u32::from_le_bytes([key[0], key[1], key[2], key[3]]) & 0x0fff_ffff;
    let r1 = u32::from_le_bytes([key[4], key[5], key[6], key[7]]) & 0x0fff_fffc;
    let r2 = u32::from_le_bytes([key[8], key[9], key[10], key[11]]) & 0x0fff_fffc;
    let r3 = u32::from_le_bytes([key[12], key[13], key[14], key[15]]) & 0x0fff_fffc;

    // Represent r as 5 x 26-bit limbs
    let lr0 = (r0 & 0x03ff_ffff) as u64;
    let lr1 = (((r0 >> 26) | (r1 << 6)) & 0x03ff_ffff) as u64;
    let lr2 = (((r1 >> 20) | (r2 << 12)) & 0x03ff_ffff) as u64;
    let lr3 = (((r2 >> 14) | (r3 << 18)) & 0x03ff_ffff) as u64;
    let lr4 = (r3 >> 8) as u64;

    let s1 = lr1 * 5;
    let s2 = lr2 * 5;
    let s3 = lr3 * 5;
    let s4 = lr4 * 5;

    let mut h0: u64 = 0;
    let mut h1: u64 = 0;
    let mut h2: u64 = 0;
    let mut h3: u64 = 0;
    let mut h4: u64 = 0;

    let mut buf = [0u8; 17];
    for chunk in msg.chunks(16) {
        buf.fill(0);
        buf[..chunk.len()].copy_from_slice(chunk);
        buf[chunk.len()] = 1;

        let t0 = u32::from_le_bytes([buf[0], buf[1], buf[2], buf[3]]) as u64;
        let t1 = u32::from_le_bytes([buf[4], buf[5], buf[6], buf[7]]) as u64;
        let t2 = u32::from_le_bytes([buf[8], buf[9], buf[10], buf[11]]) as u64;
        let t3 = u32::from_le_bytes([buf[12], buf[13], buf[14], buf[15]]) as u64;
        let t4 = buf[16] as u64;

        h0 += t0 & 0x03ff_ffff;
        h1 += ((t0 >> 26) | (t1 << 6)) & 0x03ff_ffff;
        h2 += ((t1 >> 20) | (t2 << 12)) & 0x03ff_ffff;
        h3 += ((t2 >> 14) | (t3 << 18)) & 0x03ff_ffff;
        h4 += (t3 >> 8) | (t4 << 24);

        let d0 = h0 as u128 * lr0 as u128
            + h1 as u128 * s4 as u128
            + h2 as u128 * s3 as u128
            + h3 as u128 * s2 as u128
            + h4 as u128 * s1 as u128;
        let mut d1 = h0 as u128 * lr1 as u128
            + h1 as u128 * lr0 as u128
            + h2 as u128 * s4 as u128
            + h3 as u128 * s3 as u128
            + h4 as u128 * s2 as u128;
        let mut d2 = h0 as u128 * lr2 as u128
            + h1 as u128 * lr1 as u128
            + h2 as u128 * lr0 as u128
            + h3 as u128 * s4 as u128
            + h4 as u128 * s3 as u128;
        let mut d3 = h0 as u128 * lr3 as u128
            + h1 as u128 * lr2 as u128
            + h2 as u128 * lr1 as u128
            + h3 as u128 * lr0 as u128
            + h4 as u128 * s4 as u128;
        let mut d4 = h0 as u128 * lr4 as u128
            + h1 as u128 * lr3 as u128
            + h2 as u128 * lr2 as u128
            + h3 as u128 * lr1 as u128
            + h4 as u128 * lr0 as u128;

        let mut c = (d0 >> 26) as u64;
        h0 = (d0 as u64) & 0x03ff_ffff;
        d1 += c as u128;
        c = (d1 >> 26) as u64;
        h1 = (d1 as u64) & 0x03ff_ffff;
        d2 += c as u128;
        c = (d2 >> 26) as u64;
        h2 = (d2 as u64) & 0x03ff_ffff;
        d3 += c as u128;
        c = (d3 >> 26) as u64;
        h3 = (d3 as u64) & 0x03ff_ffff;
        d4 += c as u128;
        c = (d4 >> 26) as u64;
        h4 = (d4 as u64) & 0x03ff_ffff;
        h0 += c * 5;
        c = h0 >> 26;
        h0 &= 0x03ff_ffff;
        h1 += c;
    }

    // Full carry chain
    let mut c = h1 >> 26;
    h1 &= 0x03ff_ffff;
    h2 += c;
    c = h2 >> 26;
    h2 &= 0x03ff_ffff;
    h3 += c;
    c = h3 >> 26;
    h3 &= 0x03ff_ffff;
    h4 += c;
    c = h4 >> 26;
    h4 &= 0x03ff_ffff;
    h0 += c * 5;
    c = h0 >> 26;
    h0 &= 0x03ff_ffff;
    h1 += c;

    // Compute h - p = h + 5 - 2^130
    let mut g0 = h0.wrapping_add(5);
    c = g0 >> 26;
    g0 &= 0x03ff_ffff;
    let mut g1 = h1.wrapping_add(c);
    c = g1 >> 26;
    g1 &= 0x03ff_ffff;
    let mut g2 = h2.wrapping_add(c);
    c = g2 >> 26;
    g2 &= 0x03ff_ffff;
    let mut g3 = h3.wrapping_add(c);
    c = g3 >> 26;
    g3 &= 0x03ff_ffff;
    let g4 = h4.wrapping_add(c).wrapping_sub(1 << 26);

    // Select h if g underflowed, else g (constant-time mask)
    let mut mask = (g4 >> 63).wrapping_sub(1);
    g0 &= mask;
    g1 &= mask;
    g2 &= mask;
    g3 &= mask;
    let g4m = g4 & mask;
    mask = !mask;
    h0 = (h0 & mask) | g0;
    h1 = (h1 & mask) | g1;
    h2 = (h2 & mask) | g2;
    h3 = (h3 & mask) | g3;
    h4 = (h4 & mask) | g4m;

    // Pack limbs to 4 x 32-bit words
    let f0 = (h0 | (h1 << 26)) & 0xffff_ffff;
    let f1 = ((h1 >> 6) | (h2 << 20)) & 0xffff_ffff;
    let f2 = ((h2 >> 12) | (h3 << 14)) & 0xffff_ffff;
    let f3 = ((h3 >> 18) | (h4 << 8)) & 0xffff_ffff;

    let pad0 = load_le_u32(&key[16..20]) as u64;
    let pad1 = load_le_u32(&key[20..24]) as u64;
    let pad2 = load_le_u32(&key[24..28]) as u64;
    let pad3 = load_le_u32(&key[28..32]) as u64;

    let mut acc = f0 + pad0;
    let w0 = acc as u32;
    acc = (acc >> 32) + f1 + pad1;
    let w1 = acc as u32;
    acc = (acc >> 32) + f2 + pad2;
    let w2 = acc as u32;
    acc = (acc >> 32) + f3 + pad3;
    let w3 = acc as u32;

    let mut tag = [0u8; TAG_LEN];
    tag[0..4].copy_from_slice(&w0.to_le_bytes());
    tag[4..8].copy_from_slice(&w1.to_le_bytes());
    tag[8..12].copy_from_slice(&w2.to_le_bytes());
    tag[12..16].copy_from_slice(&w3.to_le_bytes());
    tag
}

fn poly1305_aead_tag(otk: &[u8; 32], aad: &[u8], ciphertext: &[u8]) -> [u8; TAG_LEN] {
    let mut mac_data = Vec::with_capacity(aad.len() + ciphertext.len() + 48);
    mac_data.extend_from_slice(aad);
    let aad_pad = (16 - (aad.len() % 16)) % 16;
    mac_data.resize(mac_data.len() + aad_pad, 0);
    mac_data.extend_from_slice(ciphertext);
    let ct_pad = (16 - (ciphertext.len() % 16)) % 16;
    mac_data.resize(mac_data.len() + ct_pad, 0);
    mac_data.extend_from_slice(&(aad.len() as u64).to_le_bytes());
    mac_data.extend_from_slice(&(ciphertext.len() as u64).to_le_bytes());
    poly1305_mac(otk, &mac_data)
}

/// Encrypts `plaintext` with RFC 8439 ChaCha20-Poly1305, returning `(ciphertext, tag)`.
pub fn chacha20_poly1305_seal(
    key: &[u8; 32],
    nonce: &[u8; 12],
    aad: &[u8],
    plaintext: &[u8],
) -> (Vec<u8>, [u8; TAG_LEN]) {
    let poly_block = chacha20_block(key, 0, nonce);
    let mut otk = [0u8; 32];
    otk.copy_from_slice(&poly_block[..32]);

    let mut ciphertext = plaintext.to_vec();
    chacha20_xor(key, 1, nonce, &mut ciphertext);
    let tag = poly1305_aead_tag(&otk, aad, &ciphertext);
    (ciphertext, tag)
}

/// Decrypts `ciphertext` with RFC 8439 ChaCha20-Poly1305 using constant-time tag verification.
pub fn chacha20_poly1305_open(
    key: &[u8; 32],
    nonce: &[u8; 12],
    aad: &[u8],
    ciphertext: &[u8],
    tag: &[u8; TAG_LEN],
) -> Option<Vec<u8>> {
    let poly_block = chacha20_block(key, 0, nonce);
    let mut otk = [0u8; 32];
    otk.copy_from_slice(&poly_block[..32]);

    let expected = poly1305_aead_tag(&otk, aad, ciphertext);
    if !ct_eq(&expected, tag) {
        return None;
    }
    let mut plaintext = ciphertext.to_vec();
    chacha20_xor(key, 1, nonce, &mut plaintext);
    Some(plaintext)
}
