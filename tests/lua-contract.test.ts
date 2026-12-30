import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT_DIR = join(import.meta.dir, '..');

function readProjectFile(relPath: string): string {
  return readFileSync(join(ROOT_DIR, relPath), 'utf8');
}

function getStarlightBin(): string {
  const binName = process.platform === 'win32' ? 'starlight.exe' : 'starlight';
  const localBin = join(ROOT_DIR, 'node_modules/.bin', binName);
  return existsSync(localBin) ? localBin : 'starlight';
}

describe('Starlight FFI & Lua Backend Kontratı', () => {
  test('refresh never falls back to inline HTTP on the main Lua thread', () => {
    const lua = readProjectFile('backend/exchange_rate.lua');
    const refresh = lua.match(/function M\.trigger_refresh\(force\)([\s\S]*?)\nend/)![1];
    expect(refresh).not.toContain('http.get');
    expect(refresh).toMatch(/if type\(millennium\.start_coroutine\) == "function" then\s+local co = coroutine\.create\(run\)\s+active_worker_co = co\s+local ok, started = pcall\(millennium\.start_coroutine, co\)\s+if ok and started ~= false then return true end\s+active_worker_co = nil\s+end/);
    expect(refresh).toMatch(/local ok_co, running, is_main = pcall\(coroutine\.running\)\s+if ok_co and running ~= nil and not is_main then\s+run\(\)\s+return true\s+end\s+finish_refresh\(my_gen, "Coroutine scheduler unavailable"\)\s+return false\s*$/);
    expect(refresh.match(/^\s*run\(\)/gm)).toHaveLength(1);
  });

  test('.millennium/types/backend/index.d.ts gerekli FFI fonksiyonlarını ve ExchangeRateState alanlarını içerir', () => {
    const dtsPath = join(ROOT_DIR, '.millennium/types/backend/index.d.ts');
    expect(existsSync(dtsPath)).toBe(true);

    const dts = readFileSync(dtsPath, 'utf8');

    expect(dts).toContain('interface ExchangeRateState');
    expect(dts).not.toMatch(/\binterface\s+json\b/);

    const requiredFields = [
      'rate: number',
      'updated_at: number',
      'source: string',
      'refreshing: boolean',
      'error: string',
      'rev: number',
      'enabled: boolean',
      'show_usd: boolean',
      'show_original_usd: boolean',
      'convert_client_ui: boolean',
    ];
    for (const field of requiredFields) {
      expect(dts).toContain(field);
    }

    expect(dts).toContain('get_state:');
    expect(dts).toContain('request_refresh:');
    expect(dts).toContain('get_icon_svg:');
  });

  test('backend Lua modülleri ve tip tanımları Millennium runtime kontratına uygundur', () => {
    const mainLua = readProjectFile('backend/main.lua');
    const exchangeLua = readProjectFile('backend/exchange_rate.lua');

    // backend/types.lua bulunmamalı; ambient Lua tanımları lua-types/ambient.lua içinde olmalı
    expect(existsSync(join(ROOT_DIR, 'backend/types.lua'))).toBe(false);
    expect(existsSync(join(ROOT_DIR, 'lua-types/ambient.lua'))).toBe(true);

    expect(exchangeLua).toMatch(/pcall\(require, "json"\)\s+if not ok_json then\s+ok_json, json_mod = pcall\(require, "cjson"\)/);
    expect(exchangeLua).toContain('pcall(json_mod.decode, res.body)');
    expect(mainLua).not.toContain('cjson');

    // Non-blocking coroutine kullanımı ve GC anchor
    expect(exchangeLua).toContain('millennium.start_coroutine');
    expect(exchangeLua).toContain('active_worker_co');

    // Güvenli extract ve nested table doğrulaması
    expect(exchangeLua).toContain('pcall(src.extract');
    expect(exchangeLua).toMatch(/type\(parsed\.rates\)\s*(?:==|~=)\s*"table"/);

    // on_change içinde ilgisiz anahtarlar için erken çıkış (else return)
    expect(exchangeLua).toMatch(/on_change\([\s\S]*?\belse\s+return\b[\s\S]*?\n\s*end\)/);

    // on_load() içinde ve onun çağırdığı init() içinde senkron http.get olmamalı
    const onLoadMatch = mainLua.match(/local function on_load\(\)([\s\S]*?)end/);
    expect(onLoadMatch).not.toBeNull();
    expect(onLoadMatch![1]).not.toContain('http.get');

    const initMatch = exchangeLua.match(/function M\.init\(\)([\s\S]*?)\nend/);
    expect(initMatch).not.toBeNull();
    expect(initMatch![1]).not.toContain('http.get');

    // 4 API kaynağı mevcut olmalı
    expect(exchangeLua).toContain('data-api.binance.vision');
    expect(exchangeLua).toContain('api.binance.com');
    expect(exchangeLua).toContain('open.er-api.com');
    expect(exchangeLua).toContain('api.frankfurter.app');

    // HTTP timeout = 3 ve User-Agent
    expect(exchangeLua).toContain('HTTP_TIMEOUT_SECONDS  = 3');
    expect(exchangeLua).toContain('timeout = HTTP_TIMEOUT_SECONDS');
    expect(exchangeLua).toContain('HTTP_USER_AGENT');
    expect(exchangeLua).toContain('user_agent = HTTP_USER_AGENT');
    expect(exchangeLua).toContain('Millennium-Steam-TRY/1.3.0');

    // convert_client_ui state, snapshot, init ve on_change desteği
    expect(exchangeLua).toContain('convert_client_ui = true');
    expect(exchangeLua).toContain('convert_client_ui = state.convert_client_ui');
    expect(exchangeLua).toContain('millennium.config.get("convert_client_ui")');
    expect(exchangeLua).toContain('elseif key == "convert_client_ui" then');
  });

  test('millennium.toml [plugin] altındaki ilk 5 satırda id ve v1.3.0 sürümünü içerir', () => {
    expect(readProjectFile('millennium.toml')).not.toMatch(/^\s*\[patches\]/m);
    const tomlLines = readProjectFile('millennium.toml').split(/\r?\n/);
    const pluginHeaderIdx = tomlLines.findIndex((line) => line.trim() === '[plugin]');
    expect(pluginHeaderIdx).toBeGreaterThanOrEqual(0);

    const firstFivePluginLines = tomlLines.slice(pluginHeaderIdx + 1, pluginHeaderIdx + 6);
    expect(firstFivePluginLines).toContain('id = "com.kspinfps.steam-try"');
    expect(firstFivePluginLines).toContain('version = "1.3.0"');
  });

  test('boolean compatibility, refresh generations, watchdog and clock skew', () => {
    const lua = readProjectFile('backend/exchange_rate.lua');
    expect(lua).toContain('val == true or val == "true" or val == 1 or val == "1"');
    expect(lua).toContain('val == false or val == "false" or val == 0 or val == "0"');
    expect(lua).toContain('return default');
    expect(lua).toContain('REFRESH_WATCHDOG_SECONDS = 30');
    expect(lua).toContain('now - refresh_started_at >= REFRESH_WATCHDOG_SECONDS');
    expect(lua).toContain('refresh_gen = refresh_gen + 1');
    expect(lua.match(/if my_gen ~= refresh_gen then return end/g)?.length).toBeGreaterThanOrEqual(3);
    expect(lua).toContain('CLOCK_SKEW_TOLERANCE = 300');
    for (const timestamp of ['state.updated_at', 'state.last_attempt_at', 'refresh_started_at']) {
      expect(lua).toContain(timestamp + ' > now + CLOCK_SKEW_TOLERANCE');
    }
    expect(lua).toContain('cached_ts > os.time() + CLOCK_SKEW_TOLERANCE and 0');
  });

  test('recent outliers require agreement from independent providers', () => {
    const lua = readProjectFile('backend/exchange_rate.lua');
    expect(lua).toContain('age >= 0 and age < 86400');
    expect(lua).toContain('math.abs(rate - state.rate) / state.rate > 0.25');
    expect(lua.match(/family = "binance"/g)).toHaveLength(2);
    expect(lua).toContain('src.family ~= candidate.family');
    expect(lua).toContain('math.abs(rate - candidate.rate) / candidate.rate <= 0.10');
    expect(lua).toContain('family = src.family');
  });

  test('release .star paketi starlight verify ile doğrulanır (temiz klon uyumlu)', () => {
    const starlightBin = getStarlightBin();
    const distStarPath = join(ROOT_DIR, 'dist/com.kspinfps.steam-try.star');

    if (existsSync(distStarPath)) {
      const stats = statSync(distStarPath);
      expect(stats.size).toBeGreaterThan(1024);

      const verifyRes = Bun.spawnSync([starlightBin, 'verify', distStarPath], {
        cwd: ROOT_DIR,
        stdout: 'pipe',
        stderr: 'pipe',
      });
      expect(verifyRes.exitCode).toBe(0);
      return;
    }

    const tmpDir = mkdtempSync(join(tmpdir(), 'steam-try-star-'));
    try {
      const packRes = Bun.spawnSync(
        [starlightBin, 'pack', '-o', tmpDir, '--release'],
        {
          cwd: ROOT_DIR,
          stdout: 'pipe',
          stderr: 'pipe',
        },
      );
      expect(packRes.exitCode).toBe(0);

      const tmpStarPath = join(tmpDir, 'com.kspinfps.steam-try.star');
      expect(existsSync(tmpStarPath)).toBe(true);
      expect(statSync(tmpStarPath).size).toBeGreaterThan(1024);

      const verifyRes = Bun.spawnSync([starlightBin, 'verify', tmpStarPath], {
        cwd: ROOT_DIR,
        stdout: 'pipe',
        stderr: 'pipe',
      });
      expect(verifyRes.exitCode).toBe(0);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
