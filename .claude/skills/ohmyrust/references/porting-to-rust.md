# Porting Non-Rust Code to Rust

Do not rewrite blindly. Both `fast-anything` and `rust-anything` verify behavioral parity against real recorded runtime calls before swapping callers to Rust.

## Decision: `fast-anything` vs. `rust-anything`

| Goal | Tool | Philosophy |
| :--- | :--- | :--- |
| Speed up an existing app by porting only the slow bottlenecks | **`fast-anything`** (`EL4CTEO/fast-anything`) | *"Rewrite the 5% that's slow."* Profiles -> ports hot functions -> verifies -> swaps in |
| Migrate an entire module or app piece-by-piece to Rust | **`rust-anything`** (`erkamyaman/rust-anything`) | Piece-by-piece rewrite, recording inputs/throws/prints at every step |

Supported source languages include Python, JS/TS, Go, Ruby, Java, Kotlin, C/C++, PHP, C#, and more.

---

## 1. `fast-anything` (`EL4CTEO/fast-anything`)

- **Install:**
  ```bash
  npm install -g @el4ctEO/fast-anything
  # or:
  cargo install fast-anything
  ```
- **Automated Agent Loop:**
  ```bash
  fast-anything go --agent claude -- python app.py
  # or: fast-anything go --agent claude -- node app.ts
  # or: fast-anything go --agent claude -- go run .
  ```
- **Step-by-Step Workflow:**
  1. `fast-anything scan -- <cmd>` — profile and rank hot functions by time & portability.
  2. Port — record real inputs/outputs, generate Rust crate + `TASK.md`.
  3. Verify — release-build and replay recorded + edge cases.
  4. Enable/Disable — toggle the Rust replacement safely.

---

## 2. `rust-anything` (`erkamyaman/rust-anything`)

- **Install & Setup:**
  ```bash
  cargo install rust-anything
  # or: npm install -g rust-anything
  rust-anything setup
  ```
- **Workflow:**
  1. **Record:** Capture inputs, exceptions/throws, and stdout/prints from original units.
  2. **Port:** Implement the Rust equivalent.
  3. **Verify:** Run `rust-anything diff` and `rust-anything gate` to prove behavioral parity on edge cases before toggling callers.
