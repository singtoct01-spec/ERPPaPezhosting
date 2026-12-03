import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const STORAGE_URL_KEY = 'kpac_supabase_url';
const STORAGE_ANON_KEY = 'kpac_supabase_anon_key';

export type SupabaseConfigSource = 'env' | 'manual' | 'none';

export interface SupabaseConfigInfo {
  url: string;
  anonKey: string;
  source: SupabaseConfigSource;
  isConfigured: boolean;
  envUrlSet: boolean;
  envKeySet: boolean;
}

function readStorageItem(key: string): string {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return '';
    return window.localStorage.getItem(key)?.trim() ?? '';
  } catch {
    return '';
  }
}

function writeStorageItem(key: string, value: string): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    if (value) window.localStorage.setItem(key, value);
    else window.localStorage.removeItem(key);
  } catch {
    // Ignore storage unavailability in non-browser contexts
  }
}

export function getSupabaseConfig(): SupabaseConfigInfo {
  const envUrl =
    (typeof import.meta !== 'undefined' && import.meta.env?.VITE_SUPABASE_URL
      ? String(import.meta.env.VITE_SUPABASE_URL).trim()
      : '') || '';
  const envKey =
    (typeof import.meta !== 'undefined' && import.meta.env?.VITE_SUPABASE_ANON_KEY
      ? String(import.meta.env.VITE_SUPABASE_ANON_KEY).trim()
      : '') || '';

  const manualUrl = readStorageItem(STORAGE_URL_KEY);
  const manualKey = readStorageItem(STORAGE_ANON_KEY);

  // Manual override takes priority if set, otherwise env variables
  if (manualUrl && manualKey) {
    return {
      url: manualUrl,
      anonKey: manualKey,
      source: 'manual',
      isConfigured: true,
      envUrlSet: Boolean(envUrl),
      envKeySet: Boolean(envKey),
    };
  }

  if (envUrl && envKey) {
    return {
      url: envUrl,
      anonKey: envKey,
      source: 'env',
      isConfigured: true,
      envUrlSet: true,
      envKeySet: true,
    };
  }

  return {
    url: manualUrl || envUrl,
    anonKey: manualKey || envKey,
    source: 'none',
    isConfigured: false,
    envUrlSet: Boolean(envUrl),
    envKeySet: Boolean(envKey),
  };
}

export function isSupabaseConfigured(): boolean {
  return getSupabaseConfig().isConfigured;
}

export function validateSupabaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error('กรุณากรอก Supabase Project URL');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('รูปแบบ Supabase URL ไม่ถูกต้อง (ต้องขึ้นต้นด้วย https://)');
  }
  const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !(isLocal && parsed.protocol === 'http:')) {
    throw new Error('Supabase URL ต้องใช้โปรโตคอล https://');
  }
  return trimmed;
}

let cachedClient: SupabaseClient | null = null;
let cachedSignature = '';

export function getSupabaseClient(): SupabaseClient {
  const cfg = getSupabaseConfig();
  if (!cfg.isConfigured) {
    throw new Error(
      'ยังไม่ได้ตั้งค่าการเชื่อมต่อ Supabase (กรุณากดปุ่ม "ตั้งค่า Supabase" เพื่อใส่ Project URL และ Anon Key)'
    );
  }
  const sig = `${cfg.url}|${cfg.anonKey}`;
  if (!cachedClient || cachedSignature !== sig) {
    cachedClient = createClient(cfg.url, cfg.anonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
    cachedSignature = sig;
  }
  return cachedClient;
}

export function saveManualSupabaseConfig(url: string, anonKey: string): void {
  const cleanUrl = validateSupabaseUrl(url);
  const cleanKey = anonKey.trim();
  if (!cleanKey) {
    throw new Error('กรุณากรอก Supabase Anon Key');
  }
  writeStorageItem(STORAGE_URL_KEY, cleanUrl);
  writeStorageItem(STORAGE_ANON_KEY, cleanKey);
  cachedClient = null;
  cachedSignature = '';
}

export function clearManualSupabaseConfig(): void {
  writeStorageItem(STORAGE_URL_KEY, '');
  writeStorageItem(STORAGE_ANON_KEY, '');
  cachedClient = null;
  cachedSignature = '';
}

export interface ConnectionTestResult {
  ok: boolean;
  message: string;
  missingTables?: boolean;
}

const REQUIRED_CORE_TABLES = [
  'machines',
  'molds',
  'raw_materials',
  'products',
  'bom',
  'workforce',
  'production_orders',
  'stock_movements',
];

export async function testSupabaseConnection(
  customUrl?: string,
  customAnonKey?: string
): Promise<ConnectionTestResult> {
  try {
    let client: SupabaseClient;
    if (customUrl !== undefined && customAnonKey !== undefined) {
      const cleanUrl = validateSupabaseUrl(customUrl);
      const cleanKey = customAnonKey.trim();
      if (!cleanKey) {
        return { ok: false, message: 'กรุณากรอก Supabase Anon Key' };
      }
      client = createClient(cleanUrl, cleanKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
    } else {
      client = getSupabaseClient();
    }

    const missing: string[] = [];
    for (const tbl of REQUIRED_CORE_TABLES) {
      const { error } = await client.from(tbl).select('id').limit(1);
      if (error) {
        const msg = error.message || '';
        if (
          error.code === '42P01' ||
          error.code === 'PGRST205' ||
          msg.includes('does not exist') ||
          msg.includes('Could not find the table')
        ) {
          missing.push(tbl);
        } else {
          return { ok: false, message: `เชื่อมต่อล้มเหลว (${tbl}): ${msg}` };
        }
      }
    }

    if (missing.length > 0) {
      return {
        ok: false,
        missingTables: true,
        message: `เชื่อมต่อโปรเจกต์ได้แล้ว แต่ยังไม่พบตาราง: ${missing.join(', ')} — กรุณาคัดลอก SQL Schema ไปรันใน Supabase SQL Editor`,
      };
    }

    return {
      ok: true,
      message: 'เชื่อมต่อ Supabase สำเร็จและพบตารางครบทั้ง 8 ตารางหลัก + ตารางเสริมเรียบร้อย',
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}
