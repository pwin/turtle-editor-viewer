/**
 * Every test file reads the engine from disk.
 *
 * In the browser `services/semops-engine` fetches the .wasm as a Vite asset from
 * the app's own origin. Under Vitest there is no origin to fetch from, and since
 * all parsing now goes through the engine, nearly every suite needs it. These are
 * the same bytes the browser loads: `semops-wasm`'s own binary.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setSemopsWasmSource } from '@/services/semops-engine'

setSemopsWasmSource(() => readFile(join(process.cwd(), 'node_modules/semops-wasm/semops_wasm_bg.wasm')))
