Dependency gate: the age 0.11.5 line carries curve25519-dalek 4.1.3 through
x25519-dalek 2.0.1 in longhorn-config-age, and RUSTSEC-2026-0620 flags its
AVX-512 scalar-multiplication bug. Longhorn is not exposed: x25519-dalek uses
x-only multiplication, which the advisory says is unaffected, and Longhorn pins
stable Rust, where the AVX-512 backend is unavailable. The advisory is ignored
in deny.toml with the removal condition (age on curve25519-dalek >= 5.1). The
ignore was accepted by Tom on 2026-11-29; age 0.12 stays held for RUSTSEC-2026-0387.
