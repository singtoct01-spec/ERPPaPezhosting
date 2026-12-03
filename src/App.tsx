import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CalendarClock,
  CheckCircle2,
  ClipboardList,
  Database,
  DatabaseBackup,
  Download,
  FileUp,
  Layers,
  LayoutDashboard,
  Loader2,
  Menu,
  PackageCheck,
  Search,
  Settings2,
  TrendingDown,
  Users,
  X,
} from 'lucide-react';
import type {
  AppSettings,
  AuditLog,
  BomItem,
  ColorMaster,
  DailyProduction,
  DataHealthFilter,
  FactoryHoliday,
  ImportBatch,
  Machine,
  MasterTabKey,
  Mold,
  NavTab,
  PlanRevisionSnapshot,
  Product,
  ProductionOrder,
  RawMaterial,
  ResinFormula,
  RunMode,
  StockLedger,
  Warehouse,
  Workforce,
} from './types/erp';
import {
  db,
  ensureBaseSetup,
  exportFullBackupJson,
  loadAppendixDemoData,
} from './db/database';
import { isSupabaseConfigured } from './db/supabaseClient';
import {
  notifyDbError,
  subscribeDbLoading,
  subscribeDbNotifications,
  type DbNotification,
  type LoadingSnapshot,
} from './db/dbEvents';
import { downloadTextFile } from './utils/excelExport';
import { formatThaiDateTime, isFridayBackupNeeded } from './utils/thaiDate';
import { MorningDashboard } from './components/MorningDashboard';
import { ScheduleView } from './components/ScheduleView';
import { OrdersView } from './components/OrdersView';
import { StockView } from './components/StockView';
import { BomMrpView } from './components/BomMrpView';
import { StockForecastView } from './components/StockForecastView';
import { WorkforceRosterView } from './components/WorkforceRosterView';
import { ImportWizardView } from './components/ImportWizardView';
import { MasterDataView } from './components/MasterDataView';
import { ReportsAndAuditView } from './components/ReportsAndAuditView';
import { SupabaseSettingsModal } from './components/SupabaseSettingsModal';
import { ORDER_STATUS_META } from './components/ErpBadges';

const NAV_ITEMS: { id: NavTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'dashboard', label: 'แดชบอร์ดเช้า', icon: LayoutDashboard },
  { id: 'schedule', label: 'แผนการผลิต', icon: CalendarClock },
  { id: 'orders', label: 'ใบสั่งผลิต', icon: ClipboardList },
  { id: 'stock', label: 'คลัง RM / FG', icon: PackageCheck },
  { id: 'bom_mrp', label: 'สูตร BOM & แผนสั่งซื้อ', icon: Layers },
  { id: 'forecast', label: 'พยากรณ์วันสต็อกหมด', icon: TrendingDown },
  { id: 'workforce_roster', label: 'คิวเครื่อง & กำลังคน', icon: Users },
  { id: 'import', label: 'นำเข้าข้อมูล', icon: FileUp },
  { id: 'master', label: 'ข้อมูลหลัก', icon: Settings2 },
  { id: 'reports', label: 'รายงานและสำรองข้อมูล', icon: BarChart3 },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isReady, setIsReady] = useState(false);
  const [isLoadingDemo, setIsLoadingDemo] = useState(false);

  // Global search modal (Ctrl+K)
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // Navigation helper for Data Health -> MasterDataView
  const [masterInitialTab, setMasterInitialTab] = useState<MasterTabKey>('PRODUCTS');
  const [masterHealthFilter, setMasterHealthFilter] = useState<DataHealthFilter>('NONE');

  // Supabase Settings Modal + real-time loading & error notifications
  const [supabaseModalOpen, setSupabaseModalOpen] = useState(false);
  const [supabaseConfigured, setSupabaseConfigured] = useState(() => isSupabaseConfigured());
  const [dbLoading, setDbLoading] = useState<LoadingSnapshot>({ pendingCount: 0, activeLabel: null });
  const [notifications, setNotifications] = useState<DbNotification[]>([]);

  // ERP state loaded from Supabase
  const [products, setProducts] = useState<Product[]>([]);
  const [rawMaterials, setRawMaterials] = useState<RawMaterial[]>([]);
  const [molds, setMolds] = useState<Mold[]>([]);
  const [bomItems, setBomItems] = useState<BomItem[]>([]);
  const [workforce, setWorkforce] = useState<Workforce[]>([]);
  const [resinFormulas, setResinFormulas] = useState<ResinFormula[]>([]);
  const [colors, setColors] = useState<ColorMaster[]>([]);
  const [runModes, setRunModes] = useState<RunMode[]>([]);
  const [holidays, setHolidays] = useState<FactoryHoliday[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [ledger, setLedger] = useState<StockLedger[]>([]);
  const [machines, setMachines] = useState<Machine[]>([]);
  const [orders, setOrders] = useState<ProductionOrder[]>([]);
  const [dailyProductions, setDailyProductions] = useState<DailyProduction[]>([]);
  const [importBatches, setImportBatches] = useState<ImportBatch[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [revisions, setRevisions] = useState<PlanRevisionSnapshot[]>([]);

  useEffect(() => {
    const unsubLoad = subscribeDbLoading(setDbLoading);
    const unsubNotif = subscribeDbNotifications((notif) => {
      setNotifications((prev) => [notif, ...prev].slice(0, 5));
      if (notif.type === 'success') {
        setTimeout(() => {
          setNotifications((prev) => prev.filter((n) => n.id !== notif.id));
        }, 5000);
      }
    });
    return () => {
      unsubLoad();
      unsubNotif();
    };
  }, []);

  const refreshAll = useCallback(async () => {
    const configured = isSupabaseConfigured();
    setSupabaseConfigured(configured);
    if (!configured) {
      return;
    }
    const [
      prods,
      rms,
      mld,
      boms,
      wfs,
      resins,
      cols,
      modes,
      hols,
      whs,
      led,
      mach,
      ords,
      dp,
      batches,
      audits,
      sett,
      revs,
    ] = await Promise.all([
      db.products.toArray(),
      db.rawMaterials.toArray(),
      db.molds.toArray(),
      db.bomItems.toArray(),
      db.workforce.toArray(),
      db.resinFormulas.toArray(),
      db.colors.toArray(),
      db.runModes.toArray(),
      db.factoryHolidays.toArray(),
      db.warehouses.toArray(),
      db.stockLedger.toArray(),
      db.machines.toArray(),
      db.productionOrders.toArray(),
      db.dailyProductions.toArray(),
      db.importBatches.toArray(),
      db.auditLogs.toArray(),
      db.settings.get('default'),
      db.planRevisions.toArray(),
    ]);
    setProducts(prods);
    setRawMaterials(rms);
    setMolds(mld);
    setBomItems(boms);
    setWorkforce(wfs);
    setResinFormulas(resins);
    setColors(cols);
    setRunModes(modes);
    setHolidays(hols);
    setWarehouses(whs);
    setLedger(led);
    setMachines(mach);
    setOrders(ords);
    setDailyProductions(dp);
    setImportBatches(batches);
    setAuditLogs(audits);
    setSettings(sett ?? null);
    setRevisions(revs);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        if (isSupabaseConfigured()) {
          await ensureBaseSetup();
          const params = new URLSearchParams(window.location.search);
          const count = await db.products.count();
          if (params.get('autostart') === '1' && count === 0) {
            await loadAppendixDemoData();
          }
          if (!cancelled) {
            await refreshAll();
          }
        }
      } catch {
        // Error notification already emitted by trackDbOperation
      } finally {
        if (!cancelled) {
          setIsReady(true);
        }
      }
    }
    init();
    return () => {
      cancelled = true;
    };
  }, [refreshAll]);

  // Ctrl+K / Cmd+K global search listener
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
      }
      if (e.key === 'Escape') {
        setSearchOpen(false);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  const handleLoadDemo = async () => {
    if (!isSupabaseConfigured()) {
      setSupabaseModalOpen(true);
      notifyDbError('ยังไม่ได้เชื่อมต่อ Supabase', 'กรุณาตั้งค่า Supabase URL และ Anon Key ก่อนโหลดข้อมูลตัวอย่าง');
      return;
    }
    setIsLoadingDemo(true);
    try {
      await loadAppendixDemoData();
      await refreshAll();
    } catch {
      // Notification handled by trackDbOperation
    } finally {
      setIsLoadingDemo(false);
    }
  };

  const handleQuickBackup = async () => {
    try {
      const json = await exportFullBackupJson();
      const today = new Date().toISOString().slice(0, 10);
      downloadTextFile(`KPAC_ERP_Backup_${today}.json`, json, 'application/json');
      await refreshAll();
    } catch {
      // Notification handled by trackDbOperation
    }
  };

  const showFridayBackupBanner = useMemo(
    () => isFridayBackupNeeded(settings?.lastBackupAt ?? null),
    [settings?.lastBackupAt]
  );

  const activeProducts = useMemo(() => products.filter((p) => !p.isDeleted), [products]);
  const activeMachines = useMemo(() => machines.filter((m) => !m.isDeleted), [machines]);
  const activeWarehouses = useMemo(() => warehouses.filter((w) => !w.isDeleted), [warehouses]);
  const activeOrders = useMemo(() => orders.filter((o) => !o.isDeleted), [orders]);

  const handleNavigateToMasterHealth = (tabKey: MasterTabKey, filter: DataHealthFilter) => {
    setMasterInitialTab(tabKey);
    setMasterHealthFilter(filter);
    setActiveTab('master');
  };

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) {
      return {
        products: products.slice(0, 6),
        orders: orders.slice(0, 6),
      };
    }
    return {
      products: products
        .filter(
          (p) =>
            p.code.toLowerCase().includes(q) ||
            p.name.toLowerCase().includes(q) ||
            p.moldCode.toLowerCase().includes(q)
        )
        .slice(0, 8),
      orders: orders
        .filter(
          (o) =>
            o.jobNo.toLowerCase().includes(q) ||
            o.machineCode.toLowerCase().includes(q) ||
            o.productName.toLowerCase().includes(q) ||
            o.moldCode.toLowerCase().includes(q)
        )
        .slice(0, 8),
    };
  }, [searchQuery, products, orders]);

  const activeNavLabel = NAV_ITEMS.find((n) => n.id === activeTab)?.label ?? 'KPAC ERP';

  if (!isReady) {
    return (
      <div className="min-h-screen bg-slate-100 flex items-center justify-center text-sm text-slate-600">
        กำลังเตรียมฐานข้อมูล KPAC ERP...
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-100 text-slate-900 flex">
      {/* Desktop Left Sidebar */}
      <aside className="no-print hidden md:flex md:flex-col w-60 shrink-0 bg-slate-900 text-slate-100 border-r border-slate-800">
        <div className="px-4 py-4 border-b border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-sm bg-[#991B1B] text-white font-bold text-sm flex items-center justify-center shrink-0">
              KP
            </div>
            <div className="min-w-0">
              <div className="text-sm font-bold tracking-tight text-white truncate">KPAC ERP</div>
              <div className="text-[11px] text-slate-400 truncate">เคแพค อินดัสทรี จำกัด</div>
            </div>
          </div>
        </div>

        <nav className="flex-1 px-2.5 py-3 space-y-1 overflow-y-auto" aria-label="เมนูหลัก">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center gap-2.5 px-3 py-2 text-xs font-medium rounded-sm transition-colors ${
                  active
                    ? 'bg-[#991B1B] text-white'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-slate-800 space-y-2">
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            className="w-full flex items-center justify-between px-2.5 py-1.5 text-xs bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-sm border border-slate-700"
          >
            <span className="inline-flex items-center gap-1.5">
              <Search className="w-3.5 h-3.5" />
              ค้นหาด่วน
            </span>
            <kbd className="text-[10px] font-mono-num text-slate-400">Ctrl+K</kbd>
          </button>

          <button
            type="button"
            onClick={handleQuickBackup}
            className="w-full flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-100 rounded-sm border border-slate-700"
          >
            <Download className="w-3.5 h-3.5" />
            สำรองข้อมูล (.json)
          </button>

          <div className="text-[10px] text-slate-400 leading-tight px-1">
            สำรองล่าสุด:{' '}
            {settings?.lastBackupAt ? formatThaiDateTime(settings.lastBackupAt.slice(0, 16)) : 'ยังไม่เคยสำรอง'}
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="no-print fixed inset-0 z-50 md:hidden flex">
          <div className="w-64 bg-slate-900 text-slate-100 flex flex-col h-full">
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
              <span className="text-sm font-bold">KPAC ERP</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-2.5 space-y-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-2.5 px-3 py-2 text-xs font-medium rounded-sm ${
                      active ? 'bg-[#991B1B] text-white' : 'text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>
          <div
            className="flex-1 bg-slate-900/50"
            onClick={() => setMobileMenuOpen(false)}
          />
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar */}
        <header className="no-print bg-white border-b border-slate-200 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="md:hidden p-1.5 text-slate-700 hover:bg-slate-100 rounded-sm"
              aria-label="เปิดเมนู"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-sm font-semibold text-slate-900">{activeNavLabel}</div>
            {settings && (
              <div className="hidden sm:flex items-center gap-2 text-xs text-slate-500 border-l border-slate-200 pl-3">
                <span>แผนปัจจุบัน:</span>
                <strong className="text-slate-800">{settings.planPeriodLabel}</strong>
                <span className="font-mono-num text-[#991B1B] font-semibold">
                  {settings.activePlanRev}
                </span>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            {dbLoading.pendingCount > 0 && (
              <div
                role="status"
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium bg-blue-50 text-blue-800 border border-blue-200 rounded-sm"
              >
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span className="hidden sm:inline">{dbLoading.activeLabel || 'กำลังซิงค์ Supabase...'}</span>
              </div>
            )}

            <button
              type="button"
              onClick={() => setSupabaseModalOpen(true)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs border rounded-sm font-medium ${
                supabaseConfigured
                  ? 'border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-900'
                  : 'border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900'
              }`}
            >
              <Database className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">
                {supabaseConfigured ? 'Supabase เชื่อมต่อแล้ว' : 'ตั้งค่า Supabase'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-700 rounded-sm"
            >
              <Search className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">ค้นหาสินค้า / Job</span>
              <kbd className="text-[10px] font-mono-num text-slate-400">Ctrl+K</kbd>
            </button>

            <button
              type="button"
              onClick={handleQuickBackup}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 rounded-sm"
            >
              <DatabaseBackup className="w-3.5 h-3.5 text-[#991B1B]" />
              <span className="hidden sm:inline">สำรองข้อมูล</span>
            </button>
          </div>
        </header>

        {/* Supabase Setup Banner when unconfigured */}
        {!supabaseConfigured && (
          <div className="no-print bg-amber-50 border-b border-amber-200 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-950">
            <span className="inline-flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
              <span>
                <strong>ยังไม่ได้ตั้งค่าฐานข้อมูล Supabase:</strong> กรุณาวาง Project URL / Anon Key และรัน SQL Schema เพื่อเริ่มบันทึกข้อมูล
              </span>
            </span>
            <button
              type="button"
              onClick={() => setSupabaseModalOpen(true)}
              className="px-3 py-1 bg-[#991B1B] hover:bg-red-900 text-white font-semibold rounded-sm"
            >
              ตั้งค่า Supabase & ดู SQL Schema
            </button>
          </div>
        )}

        {/* Friday Backup Reminder Banner */}
        {showFridayBackupBanner && (
          <div className="no-print bg-amber-50 border-b border-amber-200 px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900">
            <span>
              <strong>แจ้งเตือนวันศุกร์:</strong> กรุณาดาวน์โหลดไฟล์สำรองข้อมูลประจำสัปดาห์เพื่อความปลอดภัยของข้อมูล
            </span>
            <button
              type="button"
              onClick={handleQuickBackup}
              className="px-3 py-1 bg-amber-700 hover:bg-amber-800 text-white font-medium rounded-sm"
            >
              สำรองข้อมูลทันที (.json)
            </button>
          </div>
        )}

        <main className="flex-1 p-4 md:p-5 max-w-[1600px] w-full mx-auto">
          {activeTab === 'dashboard' && (
            <MorningDashboard
              products={activeProducts}
              rawMaterials={rawMaterials.filter((r) => !r.isDeleted)}
              molds={molds.filter((m) => !m.isDeleted)}
              bomItems={bomItems.filter((b) => !b.isDeleted)}
              resinFormulas={resinFormulas.filter((r) => !r.isDeleted)}
              warehouses={activeWarehouses}
              ledger={ledger}
              orders={activeOrders}
              importBatches={importBatches}
              colors={colors.filter((c) => !c.isDeleted)}
              machines={activeMachines}
              holidays={holidays.filter((h) => !h.isDeleted)}
              workforce={workforce.filter((w) => !w.isDeleted)}
              settings={settings}
              onNavigate={(t) => {
                if (t === 'master') setMasterHealthFilter('NONE');
                setActiveTab(t);
              }}
              onNavigateToMasterHealth={handleNavigateToMasterHealth}
              onLoadDemo={handleLoadDemo}
              isLoadingDemo={isLoadingDemo}
            />
          )}

          {activeTab === 'schedule' && (
            <ScheduleView
              machines={activeMachines}
              orders={activeOrders}
              products={activeProducts}
              warehouses={activeWarehouses}
              ledger={ledger}
              settings={settings}
              molds={molds.filter((m) => !m.isDeleted)}
              runModes={runModes.filter((r) => !r.isDeleted)}
              holidays={holidays.filter((h) => !h.isDeleted)}
              onRefresh={refreshAll}
            />
          )}

          {activeTab === 'orders' && (
            <OrdersView
              orders={activeOrders}
              machines={activeMachines}
              products={activeProducts}
              revisions={revisions}
              warehouses={activeWarehouses}
              rawMaterials={rawMaterials.filter((r) => !r.isDeleted)}
              bomItems={bomItems.filter((b) => !b.isDeleted)}
              resinFormulas={resinFormulas.filter((r) => !r.isDeleted)}
              colors={colors.filter((c) => !c.isDeleted)}
              molds={molds.filter((m) => !m.isDeleted)}
              runModes={runModes.filter((r) => !r.isDeleted)}
              holidays={holidays.filter((h) => !h.isDeleted)}
              ledger={ledger}
              onRefresh={refreshAll}
            />
          )}

          {activeTab === 'stock' && (
            <StockView
              products={activeProducts}
              rawMaterials={rawMaterials.filter((r) => !r.isDeleted)}
              warehouses={activeWarehouses}
              ledger={ledger}
              onRefresh={refreshAll}
            />
          )}

          {activeTab === 'bom_mrp' && (
            <BomMrpView
              products={activeProducts}
              rawMaterials={rawMaterials.filter((r) => !r.isDeleted)}
              bomItems={bomItems.filter((b) => !b.isDeleted)}
              resinFormulas={resinFormulas.filter((r) => !r.isDeleted)}
              colors={colors.filter((c) => !c.isDeleted)}
              warehouses={activeWarehouses}
              ledger={ledger}
              orders={activeOrders}
              holidays={holidays.filter((h) => !h.isDeleted)}
              onNavigate={setActiveTab}
              onRefresh={refreshAll}
            />
          )}

          {activeTab === 'forecast' && (
            <StockForecastView
              products={activeProducts}
              rawMaterials={rawMaterials.filter((r) => !r.isDeleted)}
              warehouses={activeWarehouses}
              ledger={ledger}
              orders={activeOrders}
              molds={molds.filter((m) => !m.isDeleted)}
              machines={activeMachines}
              runModes={runModes.filter((r) => !r.isDeleted)}
              holidays={holidays.filter((h) => !h.isDeleted)}
              onRefresh={refreshAll}
            />
          )}

          {activeTab === 'workforce_roster' && (
            <WorkforceRosterView
              workforce={workforce.filter((w) => !w.isDeleted)}
              machines={activeMachines}
              orders={activeOrders}
              holidays={holidays.filter((h) => !h.isDeleted)}
              settings={settings}
              onRefresh={refreshAll}
            />
          )}

          {activeTab === 'import' && (
            <ImportWizardView
              products={activeProducts}
              orders={activeOrders}
              importBatches={importBatches}
              onRefresh={refreshAll}
              onLoadDemo={handleLoadDemo}
            />
          )}

          {activeTab === 'master' && (
            <MasterDataView
              products={products}
              rawMaterials={rawMaterials}
              molds={molds}
              machines={machines}
              bomItems={bomItems}
              workforce={workforce}
              resinFormulas={resinFormulas}
              warehouses={warehouses}
              colors={colors}
              runModes={runModes}
              holidays={holidays}
              orders={orders}
              dailyProductions={dailyProductions}
              stockLedger={ledger}
              auditLogs={auditLogs}
              settings={settings}
              initialTab={masterInitialTab}
              healthFilter={masterHealthFilter}
              onClearHealthFilter={() => setMasterHealthFilter('NONE')}
              onRefresh={refreshAll}
            />
          )}

          {activeTab === 'reports' && (
            <ReportsAndAuditView
              orders={activeOrders}
              ledger={ledger}
              dailyProductions={dailyProductions.filter((d) => !d.isDeleted)}
              auditLogs={auditLogs}
              settings={settings}
              onRefresh={refreshAll}
            />
          )}
        </main>
      </div>

      {/* Ctrl+K Quick Search Modal */}
      {searchOpen && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-slate-900/50 pt-16 p-4"
          onClick={() => setSearchOpen(false)}
        >
          <div
            className="bg-white border border-slate-200 rounded-sm w-full max-w-xl shadow-lg overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2 px-3 py-2.5 border-b border-slate-200">
              <Search className="w-4 h-4 text-slate-400" />
              <input
                type="text"
                autoFocus
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="พิมพ์รหัสสินค้า, ชื่อสินค้า, รหัสแม่พิมพ์, เครื่องจักร หรือเลข Job..."
                className="flex-1 text-sm outline-none"
              />
              <button
                type="button"
                onClick={() => setSearchOpen(false)}
                className="text-xs text-slate-400 hover:text-slate-700"
              >
                ESC
              </button>
            </div>

            <div className="max-h-96 overflow-y-auto divide-y divide-slate-100 text-xs">
              <div className="p-2">
                <div className="px-2 py-1 text-[11px] font-semibold text-slate-500">
                  ใบสั่งผลิต ({searchResults.orders.length})
                </div>
                {searchResults.orders.map((o) => (
                  <button
                    key={o.id}
                    type="button"
                    onClick={() => {
                      setActiveTab('schedule');
                      setSearchOpen(false);
                    }}
                    className="w-full text-left px-2 py-1.5 hover:bg-slate-50 rounded-sm flex items-center justify-between gap-2"
                  >
                    <div>
                      <span className="font-mono-num font-semibold text-slate-900 mr-2">{o.jobNo}</span>
                      <span className="font-mono-num text-[#991B1B] mr-2">{o.machineCode}</span>
                      <span className="text-slate-700">{o.productName}</span>
                    </div>
                    <span className={ORDER_STATUS_META[o.status].textClass}>
                      {ORDER_STATUS_META[o.status].label}
                    </span>
                  </button>
                ))}
                {searchResults.orders.length === 0 && (
                  <div className="px-2 py-2 text-slate-400">ไม่พบใบสั่งผลิตที่ตรงกัน</div>
                )}
              </div>

              <div className="p-2">
                <div className="px-2 py-1 text-[11px] font-semibold text-slate-500">
                  สินค้าและสต๊อก ({searchResults.products.length})
                </div>
                {searchResults.products.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setActiveTab('stock');
                      setSearchOpen(false);
                    }}
                    className="w-full text-left px-2 py-1.5 hover:bg-slate-50 rounded-sm flex items-center justify-between gap-2"
                  >
                    <div>
                      <span className="font-mono-num font-semibold text-slate-900 mr-2">{p.code}</span>
                      <span className="text-slate-700">{p.name}</span>
                    </div>
                    <span className="text-slate-400">{p.category}</span>
                  </button>
                ))}
                {searchResults.products.length === 0 && (
                  <div className="px-2 py-2 text-slate-400">ไม่พบสินค้าที่ตรงกัน</div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
      {/* Supabase Settings & SQL Schema Modal */}
      <SupabaseSettingsModal
        isOpen={supabaseModalOpen}
        onClose={() => setSupabaseModalOpen(false)}
        onConnected={async () => {
          await ensureBaseSetup();
          await refreshAll();
        }}
      />

      {/* Real-time Database Error / Success Toast Notifications */}
      {notifications.length > 0 && (
        <div className="no-print fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-md w-full pointer-events-none px-4 sm:px-0">
          {notifications.map((n) => (
            <div
              key={n.id}
              role="alert"
              className={`pointer-events-auto p-3 rounded border shadow-lg text-xs flex items-start gap-2.5 ${
                n.type === 'error'
                  ? 'bg-red-50 border-red-300 text-red-950'
                  : n.type === 'success'
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-950'
                    : 'bg-amber-50 border-amber-300 text-amber-950'
              }`}
            >
              {n.type === 'error' ? (
                <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
              ) : (
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
              )}
              <div className="flex-1 min-w-0">
                <div className="font-bold">{n.title}</div>
                <div className="mt-0.5 break-words opacity-90">{n.message}</div>
              </div>
              <button
                type="button"
                onClick={() => setNotifications((prev) => prev.filter((item) => item.id !== n.id))}
                className="text-slate-500 hover:text-slate-900 p-0.5"
                aria-label="ปิดการแจ้งเตือน"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
