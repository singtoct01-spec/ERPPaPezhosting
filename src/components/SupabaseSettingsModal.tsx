import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Database,
  Download,
  KeyRound,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import {
  clearManualSupabaseConfig,
  getSupabaseConfig,
  saveManualSupabaseConfig,
  testSupabaseConnection,
} from '../db/supabaseClient';
import { SUPABASE_SQL_SCHEMA } from '../db/supabaseSchema';
import { downloadTextFile } from '../utils/excelExport';

interface SupabaseSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConnected: () => Promise<void>;
}

export const SupabaseSettingsModal: React.FC<SupabaseSettingsModalProps> = ({
  isOpen,
  onClose,
  onConnected,
}) => {
  const [activeSubTab, setActiveSubTab] = useState<'CONFIG' | 'SQL'>('CONFIG');
  const [urlInput, setUrlInput] = useState('');
  const [anonKeyInput, setAnonKeyInput] = useState('');
  const [sourceLabel, setSourceLabel] = useState<'env' | 'manual' | 'none'>('none');
  const [isTesting, setIsTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
    missingTables?: boolean;
  } | null>(null);
  const [copiedSql, setCopiedSql] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const cfg = getSupabaseConfig();
    setUrlInput(cfg.url);
    setAnonKeyInput(cfg.anonKey);
    setSourceLabel(cfg.source);
    setTestResult(null);
    setCopiedSql(false);
  }, [isOpen]);

  if (!isOpen) return null;

  const handleSaveAndTest = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsTesting(true);
    setTestResult(null);
    try {
      const check = await testSupabaseConnection(urlInput, anonKeyInput);
      if (!check.ok && !check.missingTables) {
        setTestResult(check);
        return;
      }
      saveManualSupabaseConfig(urlInput, anonKeyInput);
      setSourceLabel('manual');
      setTestResult(check);
      if (check.ok) {
        await onConnected();
      }
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setIsTesting(false);
    }
  };

  const handleTestCurrent = async () => {
    setIsTesting(true);
    setTestResult(null);
    try {
      const check = await testSupabaseConnection(urlInput, anonKeyInput);
      setTestResult(check);
      if (check.ok) {
        await onConnected();
      }
    } finally {
      setIsTesting(false);
    }
  };

  const handleClearManual = () => {
    clearManualSupabaseConfig();
    const cfg = getSupabaseConfig();
    setUrlInput(cfg.url);
    setAnonKeyInput(cfg.anonKey);
    setSourceLabel(cfg.source);
    setTestResult({
      ok: false,
      message: 'ล้างค่าตั้งค่าในเบราว์เซอร์แล้ว',
    });
  };

  const handleCopySql = async () => {
    try {
      await navigator.clipboard.writeText(SUPABASE_SQL_SCHEMA);
      setCopiedSql(true);
      setTimeout(() => setCopiedSql(false), 2500);
    } catch {
      // Fallback: select textarea if clipboard API restricted
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
      onClick={onClose}
    >
      <div
        className="bg-white border border-slate-200 rounded-md w-full max-w-3xl shadow-xl overflow-hidden flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-3.5 bg-slate-900 text-white flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Database className="w-5 h-5 text-emerald-400" />
            <div>
              <h2 className="text-sm font-bold">ตั้งค่าการเชื่อมต่อฐานข้อมูล Supabase (PostgreSQL)</h2>
              <p className="text-[11px] text-slate-300">
                รองรับทั้ง Environment Variables (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY) และการวางคีย์โดยตรง
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-white p-1"
            aria-label="ปิดหน้าต่าง"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Sub-tabs */}
        <div className="px-5 pt-3 border-b border-slate-200 bg-slate-50 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveSubTab('CONFIG')}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border-b-2 transition-colors ${
              activeSubTab === 'CONFIG'
                ? 'border-[#991B1B] text-[#991B1B] bg-white rounded-t-sm'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            <KeyRound className="w-3.5 h-3.5" />
            1. เชื่อมต่อ Supabase URL & Anon Key
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('SQL')}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border-b-2 transition-colors ${
              activeSubTab === 'SQL'
                ? 'border-[#991B1B] text-[#991B1B] bg-white rounded-t-sm'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            <Database className="w-3.5 h-3.5" />
            2. PostgreSQL Schema (SQL Editor)
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto flex-1 space-y-4">
          {activeSubTab === 'CONFIG' ? (
            <form onSubmit={handleSaveAndTest} className="space-y-4">
              <div className="p-3 bg-slate-50 border border-slate-200 rounded text-xs flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-slate-500">แหล่งค่าตั้งค่าปัจจุบัน: </span>
                  {sourceLabel === 'env' && (
                    <span className="font-semibold text-emerald-700">
                      Environment Variables (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY)
                    </span>
                  )}
                  {sourceLabel === 'manual' && (
                    <span className="font-semibold text-blue-700">
                      กรอกผ่านหน้าตั้งค่าในเบราว์เซอร์ (Manual Fallback)
                    </span>
                  )}
                  {sourceLabel === 'none' && (
                    <span className="font-semibold text-amber-700">
                      ยังไม่ได้ตั้งค่า (กรุณากรอก URL และ Anon Key ด้านล่าง)
                    </span>
                  )}
                </div>
                {sourceLabel === 'manual' && (
                  <button
                    type="button"
                    onClick={handleClearManual}
                    className="inline-flex items-center gap-1 text-[11px] text-red-700 hover:underline"
                  >
                    <Trash2 className="w-3 h-3" />
                    ล้างค่าที่กรอกเอง
                  </button>
                )}
              </div>

              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Supabase Project URL (VITE_SUPABASE_URL)
                  </label>
                  <input
                    type="url"
                    required
                    value={urlInput}
                    onChange={(e) => setUrlInput(e.target.value)}
                    placeholder="https://your-project-id.supabase.co"
                    className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded focus:outline-none focus:border-[#991B1B]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Supabase Anon / Public Key (VITE_SUPABASE_ANON_KEY)
                  </label>
                  <textarea
                    required
                    rows={3}
                    value={anonKeyInput}
                    onChange={(e) => setAnonKeyInput(e.target.value)}
                    placeholder="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
                    className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded focus:outline-none focus:border-[#991B1B]"
                  />
                </div>
              </div>

              {testResult && (
                <div
                  className={`p-3 rounded border text-xs flex items-start gap-2 ${
                    testResult.ok
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : testResult.missingTables
                        ? 'bg-amber-50 border-amber-200 text-amber-900'
                        : 'bg-red-50 border-red-200 text-red-900'
                  }`}
                >
                  {testResult.ok ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                  )}
                  <div className="space-y-1.5">
                    <div>{testResult.message}</div>
                    {testResult.missingTables && (
                      <button
                        type="button"
                        onClick={() => setActiveSubTab('SQL')}
                        className="px-2.5 py-1 bg-amber-700 hover:bg-amber-800 text-white rounded text-[11px] font-medium"
                      >
                        เปิดหน้า SQL Schema เพื่อคัดลอกไปสร้างตาราง
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setActiveSubTab('SQL')}
                  className="text-xs text-[#991B1B] hover:underline font-medium"
                >
                  ดูคำสั่ง SQL สร้างตารางทั้งหมด →
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={isTesting}
                    onClick={handleTestCurrent}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs border border-slate-300 bg-white hover:bg-slate-50 rounded font-medium text-slate-700 disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isTesting ? 'animate-spin' : ''}`} />
                    ทดสอบอย่างเดียว
                  </button>
                  <button
                    type="submit"
                    disabled={isTesting}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs bg-[#991B1B] hover:bg-red-900 text-white rounded font-semibold disabled:opacity-50"
                  >
                    {isTesting ? 'กำลังทดสอบและบันทึก...' : 'บันทึกและเชื่อมต่อ Supabase'}
                  </button>
                </div>
              </div>
            </form>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 bg-amber-50 border border-amber-200 rounded p-3 text-xs text-amber-950">
                <div>
                  <strong>วิธีใช้งาน:</strong> คัดลอกสคริปต์ SQL ด้านล่าง แล้วนำไปวางใน{' '}
                  <strong>Supabase Dashboard → SQL Editor → New query</strong> จากนั้นกด <strong>Run</strong>
                  <div className="text-[11px] text-amber-800 mt-0.5">
                    ครอบคลุมทั้ง 6 ตารางหลัก (machines, molds, raw_materials, products, bom, workforce),{' '}
                    production_orders, stock_movements และตารางเสริมทั้งหมด
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      downloadTextFile('kpac_erp_supabase_schema.sql', SUPABASE_SQL_SCHEMA, 'text/sql')
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-amber-300 hover:bg-amber-100 rounded text-xs font-medium text-amber-900"
                  >
                    <Download className="w-3.5 h-3.5" />
                    ดาวน์โหลด .sql
                  </button>
                  <button
                    type="button"
                    onClick={handleCopySql}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#991B1B] hover:bg-red-900 text-white rounded text-xs font-semibold"
                  >
                    {copiedSql ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedSql ? 'คัดลอกแล้ว!' : 'คัดลอก SQL Script (รวม Migration)'}
                  </button>
                </div>
              </div>

              <textarea
                readOnly
                value={SUPABASE_SQL_SCHEMA}
                rows={16}
                className="w-full p-3 text-[11px] font-mono-num bg-slate-900 text-emerald-300 rounded border border-slate-700 leading-relaxed focus:outline-none"
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
