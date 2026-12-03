import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Database,
  Download,
  FileUp,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import type {
  ImportBatch,
  ImportFileType,
  Product,
  ProductionOrder,
} from '../types/erp';
import {
  APPENDIX_FILE_A,
  APPENDIX_FILE_B,
  APPENDIX_FILE_C,
  APPENDIX_FILE_D,
} from '../parsers/appendixData';
import {
  detectFileType,
  parseFileA,
  parseFileB,
  parseFileC,
  parseFileD,
  pipeTextToRows,
  workbookToRows,
  type ParsedFileAResult,
  type ParsedFileBResult,
  type ParsedFileCResult,
  type ParsedFileDResult,
  type ParseWarning,
} from '../parsers/fileParsers';
import { matchReceiptToOrder } from '../domain/scheduling';
import {
  commitFileAImport,
  commitFileBImport,
  commitFileCImport,
  commitFileDImport,
  commitMasterWorkbookImport,
  getExistingMasterContext,
  undoImportBatch,
} from '../db/database';
import {
  MASTER_SHEET_DEPENDENCY_ORDER,
  isMasterWorkbookSheets,
  parseAndValidateMasterWorkbook,
  type MasterSheetName,
  type MasterWorkbookValidationResult,
  type SheetImportMode,
} from '../parsers/masterWorkbookParser';
import {
  buildSampleMasterWorkbookSheets,
  buildSampleSixSheetMasterWorkbookSheets,
  downloadEmptyMasterTemplateExcel,
  downloadSixSheetMasterTemplateExcel,
  exportCurrentDataAsMasterExcel,
  exportValidationErrorsExcel,
  readExcelWorkbookToSheets,
} from '../parsers/masterTemplate';
import { downloadTextFile } from '../utils/excelExport';
import { formatNum } from './ErpBadges';
import { formatThaiDate } from '../utils/thaiDate';

interface ImportWizardViewProps {
  products: Product[];
  orders: ProductionOrder[];
  importBatches: ImportBatch[];
  onRefresh: () => Promise<void>;
  onLoadDemo: () => Promise<void>;
}

type PreviewPayload =
  | ParsedFileAResult
  | ParsedFileBResult
  | ParsedFileCResult
  | ParsedFileDResult;

interface MasterPreviewState {
  fileName: string;
  rawSheets: Record<string, (string | number)[][]>;
  modes: Partial<Record<MasterSheetName, SheetImportMode>>;
  validation: MasterWorkbookValidationResult;
  existingCounts: Record<MasterSheetName, number>;
}

export const ImportWizardView: React.FC<ImportWizardViewProps> = ({
  products,
  orders,
  importBatches,
  onRefresh,
  onLoadDemo,
}) => {
  const [selectedType, setSelectedType] = useState<'AUTO' | ImportFileType>('AUTO');
  const [fileName, setFileName] = useState('');
  const [preview, setPreview] = useState<PreviewPayload | null>(null);
  const [masterPreview, setMasterPreview] = useState<MasterPreviewState | null>(null);
  const [masterSkipErrors, setMasterSkipErrors] = useState(true);
  const [confirmReplaceChecked, setConfirmReplaceChecked] = useState(false);
  const [orderSelections, setOrderSelections] = useState<Record<number, string | null>>({});
  const [openingDateIso, setOpeningDateIso] = useState('2026-11-29');
  const [importOpeningStock, setImportOpeningStock] = useState(true);
  const [replaceExistingPlan, setReplaceExistingPlan] = useState(true);
  const [statusMsg, setStatusMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  const productCodesSet = useMemo(() => new Set(products.map((p) => p.code)), [products]);

  const openMasterPreview = async (
    rawSheets: Record<string, (string | number)[][]>,
    sourceName: string,
    initialModes: Partial<Record<MasterSheetName, SheetImportMode>> = {}
  ) => {
    const ctx = await getExistingMasterContext();
    const validation = parseAndValidateMasterWorkbook(rawSheets, ctx, initialModes);
    const existingCounts: Record<MasterSheetName, number> = {
      '01_สินค้า': ctx.products.filter((x) => !x.isDeleted).length,
      '02_วัตถุดิบ': ctx.rawMaterials.filter((x) => !x.isDeleted).length,
      '03_แม่พิมพ์': ctx.molds.filter((x) => !x.isDeleted).length,
      '04_เครื่องจักร': ctx.machines.filter((x) => !x.isDeleted).length,
      '05_สูตรBOM': ctx.bomItems.filter((x) => !x.isDeleted).length,
      '06_สูตรเม็ด': ctx.resinFormulas.filter((x) => !x.isDeleted).length,
      '07_สต๊อกยกมา': ctx.stockLedger.filter((l) => l.txnType === 'OPENING' && l.itemKind !== 'RAW_MATERIAL').length,
      '08_สต๊อกวัตถุดิบยกมา': ctx.stockLedger.filter((l) => l.txnType === 'OPENING' && l.itemKind === 'RAW_MATERIAL').length,
      '09_ใบสั่งผลิต': ctx.orders.filter((x) => !x.isDeleted).length,
      '10_ยอดผลิตรายวัน': ctx.dailyProductions.filter((x) => !x.isDeleted).length,
      '11_สี': ctx.colors.filter((x) => !x.isDeleted).length,
      '12_คลัง': ctx.warehouses.filter((x) => !x.isDeleted).length,
      '13_โหมดเดินเครื่อง': ctx.runModes.filter((x) => !x.isDeleted).length,
      '14_วันหยุด': ctx.holidays.filter((x) => !x.isDeleted).length,
      '15_พนักงาน': (ctx.workforce ?? []).filter((x) => !x.isDeleted).length,
    };
    setPreview(null);
    setConfirmReplaceChecked(false);
    setMasterSkipErrors(true);
    setMasterPreview({
      fileName: sourceName,
      rawSheets,
      modes: initialModes,
      validation,
      existingCounts,
    });
  };

  const handleChangeMasterMode = async (sheet: MasterSheetName, mode: SheetImportMode) => {
    if (!masterPreview) return;
    const nextModes = { ...masterPreview.modes, [sheet]: mode };
    const ctx = await getExistingMasterContext();
    const validation = parseAndValidateMasterWorkbook(masterPreview.rawSheets, ctx, nextModes);
    setConfirmReplaceChecked(false);
    setMasterPreview({
      ...masterPreview,
      modes: nextModes,
      validation,
    });
  };

  const processRows = (rows: string[][], sourceName: string, forcedType: 'AUTO' | ImportFileType) => {
    setStatusMsg(null);
    setMasterPreview(null);
    const detected =
      forcedType === 'AUTO' || forcedType === 'MASTER_WORKBOOK'
        ? detectFileType(rows, sourceName)
        : forcedType;
    setFileName(sourceName);

    if (detected === 'FILE_A') {
      const res = parseFileA(rows);
      // Match receipts to orders and check unknown codes
      const initialSelections: Record<number, string | null> = {};
      const extraWarnings: ParseWarning[] = [...res.warnings];

      for (const r of res.rows) {
        if (products.length > 0 && !productCodesSet.has(r.productCode)) {
          extraWarnings.push({
            row: r.row,
            fileType: 'FILE_A',
            code: r.productCode,
            message: `แถวที่ ${r.row}: รหัสสินค้า "${r.productCode}" (${r.productName}) ยังไม่มีในข้อมูลหลัก — ระบบจะสร้างรายการใหม่อัตโนมัติเมื่อยืนยัน`,
            severity: 'warning',
          });
        }
        const match = matchReceiptToOrder(r, orders, products);
        initialSelections[r.row] = match.matchedOrderId;
      }

      setOrderSelections(initialSelections);
      setPreview({ ...res, warnings: extraWarnings });
    } else if (detected === 'FILE_B') {
      const res = parseFileB(rows);
      const extraWarnings: ParseWarning[] = [...res.warnings];
      for (const r of res.rows) {
        if (products.length > 0 && !productCodesSet.has(r.productCode)) {
          extraWarnings.push({
            row: r.row,
            fileType: 'FILE_B',
            code: r.productCode,
            message: `แถวที่ ${r.row}: รหัสสินค้า "${r.productCode}" (${r.productName}) ยังไม่มีในข้อมูลหลัก`,
            severity: 'warning',
          });
        }
      }
      setPreview({ ...res, warnings: extraWarnings });
    } else if (detected === 'FILE_C') {
      const res = parseFileC(rows);
      setPreview(res);
    } else {
      const res = parseFileD(rows);
      setPreview(res);
    }
  };

  const handleFileUpload = async (file: File) => {
    try {
      setIsBusy(true);
      setStatusMsg(null);
      if (file.name.endsWith('.txt') || file.name.endsWith('.csv')) {
        const text = await file.text();
        const rows = text.includes('|')
          ? pipeTextToRows(text)
          : text.split(/\r?\n/).map((l) => l.split(','));
        processRows(rows, file.name, selectedType);
      } else {
        const multiSheets = await readExcelWorkbookToSheets(file);
        const sheetNames = Object.keys(multiSheets);
        if (sheetNames.length === 0) {
          setStatusMsg({ type: 'error', text: 'ไม่พบชีตข้อมูลในไฟล์ Excel ที่อัปโหลด' });
          return;
        }
        if (selectedType === 'MASTER_WORKBOOK' || (selectedType === 'AUTO' && isMasterWorkbookSheets(sheetNames))) {
          await openMasterPreview(multiSheets, file.name);
          return;
        }
        const buf = await file.arrayBuffer();
        const sheets = workbookToRows(buf);
        processRows(sheets[0].rows, file.name, selectedType);
      }
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: `ไม่สามารถอ่านไฟล์ ${file.name} ได้: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setIsBusy(false);
    }
  };

  const loadAppendixFile = async (type: ImportFileType | 'SIX_MASTER') => {
    if (type === 'SIX_MASTER') {
      setIsBusy(true);
      try {
        await openMasterPreview(
          buildSampleSixSheetMasterWorkbookSheets(),
          'แบบฟอร์ม_6ตารางหลัก_Supabase.xlsx'
        );
      } finally {
        setIsBusy(false);
      }
      return;
    }
    if (type === 'MASTER_WORKBOOK') {
      setIsBusy(true);
      try {
        await openMasterPreview(
          buildSampleMasterWorkbookSheets(),
          'แบบฟอร์มข้อมูลหลัก_KPAC_ตัวอย่าง_15ชีต.xlsx'
        );
      } finally {
        setIsBusy(false);
      }
      return;
    }
    if (type === 'FILE_A') {
      processRows(pipeTextToRows(APPENDIX_FILE_A), 'ภาคผนวก_A_รับสินค้าผลิตเสร็จ_30-11-2569.xls', 'FILE_A');
    } else if (type === 'FILE_B') {
      processRows(pipeTextToRows(APPENDIX_FILE_B), 'ภาคผนวก_B_ใบเบิก_30-11-2569.xls', 'FILE_B');
    } else if (type === 'FILE_C') {
      processRows(pipeTextToRows(APPENDIX_FILE_C), 'ภาคผนวก_C_แผนการผลิต_REV02.xlsx', 'FILE_C');
    } else {
      processRows(pipeTextToRows(APPENDIX_FILE_D), 'ภาคผนวก_D_รายงานยอดสินค้า_02-12-2569.xlsx', 'FILE_D');
    }
  };

  const handleCommit = async () => {
    if (!preview) return;
    setIsBusy(true);
    setStatusMsg(null);
    try {
      if (preview.fileType === 'FILE_A') {
        const res = await commitFileAImport({
          rows: preview.rows,
          fileName,
          dateRangeLabel: preview.dateRangeLabel,
          orderSelections,
          warningsCount: preview.warnings.length,
        });
        setStatusMsg({
          type: 'success',
          text: `บันทึกไฟล์รับผลิตเสร็จเรียบร้อย: เพิ่ม ${res.insertedCount} รายการ, ข้ามรายการซ้ำ ${res.skippedDuplicates} รายการ, อัปเดตใบสั่งผลิต ${res.updatedOrders} ใบ`,
        });
      } else if (preview.fileType === 'FILE_B') {
        const res = await commitFileBImport({
          rows: preview.rows,
          fileName,
          dateRangeLabel: preview.dateRangeLabel,
          warningsCount: preview.warnings.length,
        });
        setStatusMsg({
          type: 'success',
          text: `บันทึกไฟล์ใบเบิกเรียบร้อย: เพิ่ม ${res.insertedCount} รายการ, ข้ามรายการซ้ำ ${res.skippedDuplicates} รายการ`,
        });
      } else if (preview.fileType === 'FILE_C') {
        const res = await commitFileCImport({
          orders: preview.orders,
          fileName,
          periodLabel: preview.periodLabel,
          revLabel: preview.revLabel,
          replaceExisting: replaceExistingPlan,
          warningsCount: preview.warnings.length,
        });
        setStatusMsg({
          type: 'success',
          text: `นำเข้าแผนการผลิต ${preview.revLabel} สำเร็จ (${res.importedCount} ใบสั่งผลิต)`,
        });
      } else if (preview.fileType === 'FILE_D') {
        const res = await commitFileDImport({
          parsedProducts: preview.products,
          fileName,
          openingDateIso,
          importOpeningStock,
        });
        setStatusMsg({
          type: 'success',
          text: `นำเข้าข้อมูลหลักสินค้า ${res.productsAdded} รายการ และยอดยกมา ${res.openingEntries} รายการสำเร็จ`,
        });
      }
      setPreview(null);
      await onRefresh();
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: `เกิดข้อผิดพลาดในการบันทึก: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setIsBusy(false);
    }
  };

  const handleCommitMaster = async () => {
    if (!masterPreview) return;
    const hasReplace = masterPreview.validation.sheetsPresent.some(
      (s) => masterPreview.modes[s] === 'REPLACE'
    );
    if (hasReplace && !confirmReplaceChecked) {
      setStatusMsg({
        type: 'error',
        text: 'กรุณาติ๊กยืนยันการ "แทนที่ทั้งชีต" ก่อนบันทึกข้อมูล',
      });
      return;
    }
    if (!masterSkipErrors && masterPreview.validation.allErrors.length > 0) {
      setMasterPreview(null);
      setStatusMsg({
        type: 'error',
        text: 'ยกเลิกการนำเข้าทั้งหมดเนื่องจากพบแถวข้อมูลที่ไม่ถูกต้อง',
      });
      return;
    }
    setIsBusy(true);
    setStatusMsg(null);
    try {
      const res = await commitMasterWorkbookImport({
        validation: masterPreview.validation,
        fileName: masterPreview.fileName,
        modes: masterPreview.modes,
      });
      setMasterPreview(null);
      setStatusMsg({
        type: 'success',
        text: `นำเข้าข้อมูลหลักสำเร็จ ${res.sheetsImported} ชีต (${formatNum(res.totalRecords)} รายการ) สามารถกด "ยกเลิกทั้ง Batch" ด้านล่างเพื่อคืนค่าเดิมได้`,
      });
      await onRefresh();
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: `เกิดข้อผิดพลาดในการบันทึกข้อมูลหลัก: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setIsBusy(false);
    }
  };

  const handleUndo = async (batchId: string) => {
    setIsBusy(true);
    try {
      const removed = await undoImportBatch(batchId);
      setStatusMsg({
        type: 'success',
        text: `ยกเลิก Batch สำเร็จ (คืนค่า / ถอดรายการ ${formatNum(removed)} รายการ)`,
      });
      await onRefresh();
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: `ยกเลิก Batch ล้มเหลว: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <h1 className="text-lg font-bold text-slate-900">นำเข้าไฟล์ Excel และแบบฟอร์มข้อมูลหลัก</h1>
            <p className="text-xs text-slate-600 mt-0.5">
              รองรับทั้งไฟล์ประจำวัน (ไฟล์ A/B/C/D) และแบบฟอร์มข้อมูลหลัก Master Data 14 ชีต (.xlsx)
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => downloadSixSheetMasterTemplateExcel()}
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-medium rounded-md cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-blue-700" />
              ดาวน์โหลดแบบฟอร์ม 6 ตารางหลัก (.xlsx)
            </button>

            <button
              type="button"
              onClick={() => downloadEmptyMasterTemplateExcel()}
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-medium rounded-md cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-red-800" />
              ดาวน์โหลดแบบฟอร์มครบ 15 ชีต (.xlsx)
            </button>

            <button
              type="button"
              onClick={async () => {
                const ctx = await getExistingMasterContext();
                exportCurrentDataAsMasterExcel(ctx);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-medium rounded-md cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-emerald-700" />
              ส่งออกข้อมูลปัจจุบันเป็นแบบฟอร์ม
            </button>

            <button
              type="button"
              disabled={isBusy}
              onClick={async () => {
                setIsBusy(true);
                try {
                  await onLoadDemo();
                  setStatusMsg({
                    type: 'success',
                    text: 'โหลดข้อมูลตัวอย่าง KPAC ผ่าน parser แบบฟอร์ม Master Data (670 สินค้า, 20 วัตถุดิบ, 112+ แม่พิมพ์, 37 เครื่อง, 129+ BOM, 450 สต๊อกยกมา, 103 ใบสั่ง) เรียบร้อยแล้ว',
                  });
                } finally {
                  setIsBusy(false);
                }
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-md cursor-pointer disabled:opacity-50"
            >
              <Database className="w-3.5 h-3.5" />
              โหลดชุดข้อมูลตัวอย่าง KPAC
            </button>
          </div>
        </div>

        {/* Upload Zone */}
        <div className="mt-4 grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2">
            <label
              htmlFor="excel-file-input"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const file = e.dataTransfer.files?.[0];
                if (file) void handleFileUpload(file);
              }}
              className="flex flex-col items-center justify-center border-2 border-dashed border-slate-300 hover:border-red-700 rounded-lg p-6 bg-slate-50/60 cursor-pointer transition-colors"
            >
              <FileUp className="w-7 h-7 text-red-800 mb-2" />
              <span className="text-sm font-semibold text-slate-900">
                ลากไฟล์ .xls / .xlsx มาวางที่นี่ หรือคลิกเพื่อเลือกไฟล์
              </span>
              <span className="text-xs text-slate-500 mt-1">
                ระบบจะตรวจจับชนิดไฟล์ให้อัตโนมัติ และแสดงหน้าตรวจสอบก่อนบันทึกทุกครั้ง
              </span>
              <input
                id="excel-file-input"
                type="file"
                accept=".xls,.xlsx,.csv,.txt"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleFileUpload(f);
                  e.target.value = '';
                }}
              />
            </label>
          </div>

          <div className="border border-slate-200 rounded-lg p-4 bg-slate-50/40 space-y-3">
            <div>
              <label htmlFor="import-type-select" className="block text-xs font-semibold text-slate-700 mb-1">
                ชนิดไฟล์ (หรือเลือกอัตโนมัติ)
              </label>
              <select
                id="import-type-select"
                value={selectedType}
                onChange={(e) => setSelectedType(e.target.value as 'AUTO' | ImportFileType)}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md"
              >
                <option value="AUTO">ตรวจจับอัตโนมัติ (แนะนำ)</option>
                <option value="MASTER_WORKBOOK">แบบฟอร์มข้อมูลหลัก Master Data (14 ชีต)</option>
                <option value="FILE_A">ไฟล์ A — รับสินค้าผลิตเสร็จ (เข้าสต๊อก)</option>
                <option value="FILE_B">ไฟล์ B — รายงานใบเบิก (ตัดสต๊อก)</option>
                <option value="FILE_C">ไฟล์ C — แผนการผลิต (REV.xx)</option>
                <option value="FILE_D">ไฟล์ D — รายงานยอดสินค้า (Master + ยอดยกมา)</option>
              </select>
            </div>

            <div>
              <div className="text-xs font-semibold text-slate-700 mb-1.5">
                ทดสอบอ่านจากข้อมูลตัวอย่างภาคผนวก / แบบฟอร์ม:
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => void loadAppendixFile('SIX_MASTER')}
                  className="col-span-2 px-2.5 py-1.5 text-xs bg-blue-50 border border-blue-300 hover:bg-blue-100 rounded text-blue-950 font-semibold cursor-pointer"
                >
                  ทดสอบนำเข้า 6 ตารางหลัก (Supabase Ready)
                </button>
                <button
                  type="button"
                  onClick={() => void loadAppendixFile('MASTER_WORKBOOK')}
                  className="col-span-2 px-2.5 py-1.5 text-xs bg-amber-50 border border-amber-300 hover:bg-amber-100 rounded text-amber-950 font-semibold cursor-pointer"
                >
                  ทดสอบแบบฟอร์ม Master Data (15 ชีต)
                </button>
                <button
                  type="button"
                  onClick={() => void loadAppendixFile('FILE_A')}
                  className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 hover:bg-slate-100 rounded text-slate-800 font-medium cursor-pointer"
                >
                  ภาคผนวก A (รับผลิต)
                </button>
                <button
                  type="button"
                  onClick={() => void loadAppendixFile('FILE_B')}
                  className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 hover:bg-slate-100 rounded text-slate-800 font-medium cursor-pointer"
                >
                  ภาคผนวก B (ใบเบิก)
                </button>
                <button
                  type="button"
                  onClick={() => void loadAppendixFile('FILE_C')}
                  className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 hover:bg-slate-100 rounded text-slate-800 font-medium cursor-pointer"
                >
                  ภาคผนวก C (แผนผลิต)
                </button>
                <button
                  type="button"
                  onClick={() => void loadAppendixFile('FILE_D')}
                  className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 hover:bg-slate-100 rounded text-slate-800 font-medium cursor-pointer"
                >
                  ภาคผนวก D (สินค้า)
                </button>
              </div>
            </div>
          </div>
        </div>

        {statusMsg && (
          <div
            className={`mt-4 px-4 py-3 rounded-md text-sm flex items-center gap-2 border ${
              statusMsg.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-red-50 border-red-200 text-red-900'
            }`}
          >
            {statusMsg.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-red-700 shrink-0" />
            )}
            <span>{statusMsg.text}</span>
          </div>
        )}
      </div>

      {/* Master Data Multi-Sheet Validation Preview */}
      {masterPreview && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-col md:flex-row md:items-center md:justify-between gap-3 bg-slate-50">
            <div>
              <div className="text-xs text-slate-500">
                ตรวจสอบแบบฟอร์มข้อมูลหลักก่อนบันทึก · {masterPreview.fileName}
              </div>
              <h2 className="text-base font-bold text-slate-900">
                พบชีตข้อมูล {masterPreview.validation.sheetsPresent.length} ชีต · ข้อผิดพลาด{' '}
                <span
                  className={
                    masterPreview.validation.allErrors.length > 0 ? 'text-red-700' : 'text-emerald-700'
                  }
                >
                  {masterPreview.validation.allErrors.length} รายการ
                </span>
              </h2>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {masterPreview.validation.allErrors.length > 0 && (
                <button
                  type="button"
                  onClick={() => exportValidationErrorsExcel(masterPreview.validation.allErrors)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs bg-white border border-red-300 text-red-800 hover:bg-red-50 rounded cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  ดาวน์โหลดรายการแถวที่ผิดเป็น Excel
                </button>
              )}
              <button
                type="button"
                onClick={() => setMasterPreview(null)}
                className="px-3 py-1.5 text-xs bg-white border border-slate-300 hover:bg-slate-100 rounded text-slate-700 cursor-pointer"
              >
                ยกเลิก
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={handleCommitMaster}
                className="px-4 py-1.5 text-xs font-semibold bg-red-800 hover:bg-red-900 text-white rounded cursor-pointer disabled:opacity-50"
              >
                {isBusy ? 'กำลังบันทึก...' : 'ยืนยันนำเข้าข้อมูลหลัก'}
              </button>
            </div>
          </div>

          <div className="p-4 space-y-4">
            {/* Sheet-by-sheet table */}
            <div className="overflow-x-auto border border-slate-200 rounded">
              <table className="w-full text-xs text-left">
                <thead className="kpac-yellow-th border-b border-slate-300">
                  <tr>
                    <th className="px-3 py-2">ลำดับพึ่งพา / ชีต</th>
                    <th className="px-3 py-2 text-right">แถวข้อมูล</th>
                    <th className="px-3 py-2 text-right text-emerald-800">เพิ่มใหม่</th>
                    <th className="px-3 py-2 text-right text-amber-800">อัปเดต</th>
                    <th className="px-3 py-2 text-right text-red-700">แถวผิด</th>
                    <th className="px-3 py-2">โหมดนำเข้าสำหรับชีตนี้</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {MASTER_SHEET_DEPENDENCY_ORDER.filter((s) =>
                    masterPreview.validation.sheetsPresent.includes(s)
                  ).map((sheetName, idx) => {
                    const v = masterPreview.validation;
                    const resMap: Record<MasterSheetName, { totalDataRows: number; newCount: number; updateCount: number; errorCount: number }> = {
                      '01_สินค้า': v.products,
                      '02_วัตถุดิบ': v.rawMaterials,
                      '03_แม่พิมพ์': v.molds,
                      '04_เครื่องจักร': v.machines,
                      '05_สูตรBOM': v.bomItems,
                      '06_สูตรเม็ด': v.resinFormulas,
                      '07_สต๊อกยกมา': v.openingProductStock,
                      '08_สต๊อกวัตถุดิบยกมา': v.openingMaterialStock,
                      '09_ใบสั่งผลิต': v.orders,
                      '10_ยอดผลิตรายวัน': v.dailyProductions,
                      '11_สี': v.colors,
                      '12_คลัง': v.warehouses,
                      '13_โหมดเดินเครื่อง': v.runModes,
                      '14_วันหยุด': v.holidays,
                      '15_พนักงาน': v.workforce,
                    };
                    const stats = resMap[sheetName];
                    const curMode = masterPreview.modes[sheetName] ?? 'UPSERT';
                    return (
                      <tr key={sheetName} className="hover:bg-slate-50">
                        <td className="px-3 py-2 font-semibold text-slate-900">
                          <span className="font-mono-num text-slate-400 mr-1.5">{idx + 1}.</span>
                          {sheetName}
                        </td>
                        <td className="px-3 py-2 text-right font-mono-num">{formatNum(stats.totalDataRows)}</td>
                        <td className="px-3 py-2 text-right font-mono-num text-emerald-700 font-semibold">
                          {formatNum(stats.newCount)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono-num text-amber-700 font-semibold">
                          {formatNum(stats.updateCount)}
                        </td>
                        <td
                          className={`px-3 py-2 text-right font-mono-num font-semibold ${
                            stats.errorCount > 0 ? 'text-red-700' : 'text-slate-400'
                          }`}
                        >
                          {formatNum(stats.errorCount)}
                        </td>
                        <td className="px-3 py-2">
                          <select
                            aria-label={`โหมดนำเข้า ${sheetName}`}
                            value={curMode}
                            onChange={(e) =>
                              void handleChangeMasterMode(sheetName, e.target.value as SheetImportMode)
                            }
                            className="px-2 py-1 text-xs border border-slate-300 rounded bg-white"
                          >
                            <option value="UPSERT">เพิ่มและอัปเดตรายการที่รหัสตรงกัน</option>
                            <option value="ADD_ONLY">เพิ่มใหม่เท่านั้น (ข้ามรหัสซ้ำ)</option>
                            <option value="REPLACE">
                              แทนที่ทั้งชีต (ลบของเดิม {formatNum(masterPreview.existingCounts[sheetName])} รายการ)
                            </option>
                          </select>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Replace warning box */}
            {masterPreview.validation.sheetsPresent.some(
              (s) => masterPreview.modes[s] === 'REPLACE'
            ) && (
              <div className="bg-red-50 border border-red-200 rounded p-3 text-xs text-red-900 space-y-2">
                <div className="font-bold">
                  คำเตือนโหมด "แทนที่ทั้งชีต": ข้อมูลเดิมในชีตต่อไปนี้จะถูกลบออกทั้งหมดก่อนบันทึกข้อมูลใหม่:
                </div>
                <ul className="list-disc pl-5 space-y-0.5">
                  {masterPreview.validation.sheetsPresent
                    .filter((s) => masterPreview.modes[s] === 'REPLACE')
                    .map((s) => (
                      <li key={s}>
                        {s}: ลบข้อมูลเดิม {formatNum(masterPreview.existingCounts[s])} รายการ
                      </li>
                    ))}
                </ul>
                <label className="inline-flex items-center gap-2 font-semibold cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={confirmReplaceChecked}
                    onChange={(e) => setConfirmReplaceChecked(e.target.checked)}
                  />
                  ยืนยันการแทนที่ข้อมูลเดิมในชีตที่เลือก
                </label>
              </div>
            )}

            {/* Validation errors */}
            {masterPreview.validation.allErrors.length > 0 && (
              <div className="border border-red-200 rounded overflow-hidden">
                <div className="bg-red-50 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 border-b border-red-200">
                  <span className="text-xs font-bold text-red-900">
                    พบแถวข้อมูลไม่ถูกต้อง {masterPreview.validation.allErrors.length} รายการ (แถวที่ผิดจะไม่ขวางแถวที่ถูกต้อง)
                  </span>
                  <div className="flex items-center gap-3 text-xs">
                    <label className="inline-flex items-center gap-1 cursor-pointer">
                      <input
                        type="radio"
                        checked={masterSkipErrors}
                        onChange={() => setMasterSkipErrors(true)}
                      />
                      นำเข้าเฉพาะแถวที่ถูกต้อง
                    </label>
                    <label className="inline-flex items-center gap-1 cursor-pointer">
                      <input
                        type="radio"
                        checked={!masterSkipErrors}
                        onChange={() => setMasterSkipErrors(false)}
                      />
                      ยกเลิกทั้งหมด
                    </label>
                  </div>
                </div>
                <div className="max-h-60 overflow-y-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 border-b border-slate-200">
                      <tr>
                        <th className="px-3 py-1.5">ชีต</th>
                        <th className="px-3 py-1.5 text-right">แถวที่</th>
                        <th className="px-3 py-1.5">คอลัมน์</th>
                        <th className="px-3 py-1.5">สาเหตุความผิดพลาด</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {masterPreview.validation.allErrors.slice(0, 100).map((err, i) => (
                        <tr key={`${err.sheet}-${err.row}-${i}`} className="bg-white">
                          <td className="px-3 py-1.5 font-semibold">{err.sheet}</td>
                          <td className="px-3 py-1.5 text-right font-mono-num">{err.row}</td>
                          <td className="px-3 py-1.5 text-slate-700">{err.column}</td>
                          <td className="px-3 py-1.5 text-red-700">{err.message}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Preview Screen */}
      {preview && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-col md:flex-row md:items-center md:justify-between gap-3 bg-slate-50">
            <div>
              <div className="text-xs text-slate-500">
                ตรวจสอบก่อนบันทึก · {fileName} · ชนิด: {preview.fileType}
              </div>
              <h2 className="text-base font-bold text-slate-900">
                {preview.fileType === 'FILE_A' &&
                  `รับสินค้าผลิตเสร็จ ${preview.rows.length} รายการ (รวม ${formatNum(preview.computedGrandTotal)} ชิ้น)`}
                {preview.fileType === 'FILE_B' &&
                  `ใบเบิกสินค้า ${preview.rows.length} รายการ (รวม ${formatNum(preview.computedGrandTotal)} ชิ้น)`}
                {preview.fileType === 'FILE_C' &&
                  `แผนการผลิต ${preview.revLabel} (${preview.orders.length} ใบสั่งผลิต)`}
                {preview.fileType === 'FILE_D' &&
                  `ข้อมูลสินค้า ${preview.products.length} รายการ`}
              </h2>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  downloadTextFile(
                    `parsed_${preview.fileType.toLowerCase()}.json`,
                    JSON.stringify(preview, null, 2)
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white border border-slate-300 hover:bg-slate-50 rounded-md text-slate-700 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                ดาวน์โหลดผลการอ่าน (JSON)
              </button>
              <button
                type="button"
                onClick={() => setPreview(null)}
                className="px-3 py-2 text-xs font-medium bg-white border border-slate-300 hover:bg-slate-50 rounded-md text-slate-700 cursor-pointer"
              >
                ยกเลิก
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={handleCommit}
                className="px-4 py-2 text-xs font-semibold bg-red-800 hover:bg-red-900 text-white rounded-md cursor-pointer disabled:opacity-50"
              >
                {isBusy ? 'กำลังบันทึก...' : 'ยืนยันนำเข้าข้อมูล'}
              </button>
            </div>
          </div>

          {/* Options per File Type */}
          {preview.fileType === 'FILE_D' && (
            <div className="px-5 py-3 bg-amber-50/50 border-b border-slate-200 flex flex-wrap items-center gap-4 text-xs">
              <label className="flex items-center gap-2 font-medium text-slate-800">
                <input
                  type="checkbox"
                  checked={importOpeningStock}
                  onChange={(e) => setImportOpeningStock(e.target.checked)}
                />
                ตั้งยอดยกมาเริ่มต้น (OPENING) จากยอดโรงเก่า/โรงใหม่
              </label>
              <label className="flex items-center gap-2 font-medium text-slate-800">
                วันที่ยอดยกมา:
                <input
                  type="date"
                  value={openingDateIso}
                  onChange={(e) => setOpeningDateIso(e.target.value)}
                  className="px-2 py-1 border border-slate-300 rounded bg-white font-mono-num"
                />
              </label>
            </div>
          )}

          {preview.fileType === 'FILE_C' && (
            <div className="px-5 py-3 bg-amber-50/50 border-b border-slate-200 flex flex-wrap items-center gap-4 text-xs">
              <label className="flex items-center gap-2 font-medium text-slate-800">
                <input
                  type="checkbox"
                  checked={replaceExistingPlan}
                  onChange={(e) => setReplaceExistingPlan(e.target.checked)}
                />
                แทนที่แผนการผลิตเดิมทั้งหมด (บันทึกแผนเดิมเป็น Snapshot สำหรับเทียบ REV)
              </label>
            </div>
          )}

          {/* Warnings List */}
          {preview.warnings.length > 0 && (
            <div className="px-5 py-3 bg-amber-50 border-b border-amber-200 space-y-1 max-h-48 overflow-y-auto">
              <div className="text-xs font-bold text-amber-900">
                พบข้อสังเกต / คำเตือน ({preview.warnings.length} รายการ) — กรุณาตรวจสอบก่อนยืนยัน:
              </div>
              {preview.warnings.map((w, idx) => (
                <div
                  key={idx}
                  className={`text-xs ${w.severity === 'error' ? 'text-red-800 font-semibold' : 'text-amber-800'}`}
                >
                  • {w.message}
                </div>
              ))}
            </div>
          )}

          {/* Preview Data Table */}
          <div className="overflow-x-auto max-h-96">
            {preview.fileType === 'FILE_A' && (
              <table className="w-full text-xs text-left">
                <thead className="kpac-yellow-th sticky top-0 border-b border-slate-200">
                  <tr>
                    <th className="px-3 py-2">วันที่</th>
                    <th className="px-3 py-2">เลขที่เอกสาร</th>
                    <th className="px-3 py-2">รหัสสินค้า</th>
                    <th className="px-3 py-2">ชื่อสินค้า</th>
                    <th className="px-3 py-2">คลัง</th>
                    <th className="px-3 py-2 text-right">จำนวน</th>
                    <th className="px-3 py-2">ผูกเข้าใบสั่งผลิต (เลือกเมื่อก้ำกึ่ง)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {preview.rows.map((r) => {
                    const match = matchReceiptToOrder(r, orders, products);
                    const selected = orderSelections[r.row] ?? '';
                    return (
                      <tr key={`${r.row}-${r.docNo}`} className="hover:bg-slate-50">
                        <td className="px-3 py-2 font-mono-num">{formatThaiDate(r.date)}</td>
                        <td className="px-3 py-2 font-mono-num">{r.docNo}</td>
                        <td className="px-3 py-2 font-mono-num font-semibold">{r.productCode}</td>
                        <td className="px-3 py-2">{r.productName}</td>
                        <td className="px-3 py-2">{r.warehouseCode}</td>
                        <td className="px-3 py-2 text-right font-mono-num font-semibold">
                          {formatNum(r.qty)} {r.unit}
                        </td>
                        <td className="px-3 py-2">
                          <select
                            aria-label={`เลือกใบสั่งผลิตสำหรับ ${r.productCode}`}
                            value={selected ?? ''}
                            onChange={(e) =>
                              setOrderSelections((prev) => ({
                                ...prev,
                                [r.row]: e.target.value || null,
                              }))
                            }
                            className={`px-2 py-1 text-xs border rounded w-full max-w-xs ${
                              match.matchType === 'AMBIGUOUS' && !selected
                                ? 'border-amber-500 bg-amber-50'
                                : 'border-slate-300 bg-white'
                            }`}
                          >
                            <option value="">
                              {match.matchType === 'AMBIGUOUS'
                                ? '-- ก้ำกึ่ง: กรุณาเลือกใบสั่ง --'
                                : '-- ไม่ผูกใบสั่งผลิต (เข้าสต๊อกอย่างเดียว) --'}
                            </option>
                            {(match.candidates.length > 0 ? match.candidates : orders.slice(0, 30)).map(
                              (o) => (
                                <option key={o.id} value={o.id}>
                                  {o.jobNo} ({o.machineCode} · {o.productName})
                                </option>
                              )
                            )}
                          </select>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}

            {preview.fileType === 'FILE_B' && (
              <table className="w-full text-xs text-left">
                <thead className="kpac-yellow-th sticky top-0 border-b border-slate-200">
                  <tr>
                    <th className="px-3 py-2">วันที่</th>
                    <th className="px-3 py-2">เลขที่ใบเบิก</th>
                    <th className="px-3 py-2">หมายเหตุ (LC/ลูกค้า)</th>
                    <th className="px-3 py-2">รหัสสินค้า</th>
                    <th className="px-3 py-2">ชื่อสินค้า</th>
                    <th className="px-3 py-2">คลัง</th>
                    <th className="px-3 py-2 text-right">จำนวนเบิก</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {preview.rows.map((r, idx) => (
                    <tr key={idx} className="hover:bg-slate-50">
                      <td className="px-3 py-2 font-mono-num">{formatThaiDate(r.date)}</td>
                      <td className="px-3 py-2 font-mono-num">{r.docNo}</td>
                      <td className="px-3 py-2 font-medium text-slate-900">{r.remark || '-'}</td>
                      <td className="px-3 py-2 font-mono-num">{r.productCode}</td>
                      <td className="px-3 py-2">{r.productName}</td>
                      <td className="px-3 py-2">{r.warehouseCode}</td>
                      <td className="px-3 py-2 text-right font-mono-num font-semibold text-red-700">
                        -{formatNum(r.qty)} {r.unit}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {preview.fileType === 'FILE_C' && (
              <table className="w-full text-xs text-left">
                <thead className="kpac-yellow-th sticky top-0 border-b border-slate-200">
                  <tr>
                    <th className="px-3 py-2">เครื่อง</th>
                    <th className="px-3 py-2">ใบสั่งผลิต</th>
                    <th className="px-3 py-2">สินค้า</th>
                    <th className="px-3 py-2">แม่พิมพ์</th>
                    <th className="px-3 py-2 text-right">เป้า</th>
                    <th className="px-3 py-2 text-right">ผลิตได้</th>
                    <th className="px-3 py-2 text-right">คงเหลือ</th>
                    <th className="px-3 py-2">สถานะ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {preview.orders.map((o, idx) => (
                    <tr key={idx} className="hover:bg-slate-50">
                      <td className="px-3 py-2 font-mono-num font-semibold">{o.machineCode}</td>
                      <td className="px-3 py-2 font-mono-num">{o.jobNo}</td>
                      <td className="px-3 py-2">{o.productName}</td>
                      <td className="px-3 py-2 font-mono-num">{o.moldCode}</td>
                      <td className="px-3 py-2 text-right font-mono-num">{formatNum(o.targetQty)}</td>
                      <td className="px-3 py-2 text-right font-mono-num">{formatNum(o.producedQty)}</td>
                      <td
                        className={`px-3 py-2 text-right font-mono-num font-semibold ${
                          o.remainingQty < 0 ? 'text-red-700' : 'text-emerald-700'
                        }`}
                      >
                        {formatNum(o.remainingQty)}
                      </td>
                      <td className="px-3 py-2">{o.rawStatusText || o.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {preview.fileType === 'FILE_D' && (
              <table className="w-full text-xs text-left">
                <thead className="kpac-yellow-th sticky top-0 border-b border-slate-200">
                  <tr>
                    <th className="px-3 py-2">หมวด</th>
                    <th className="px-3 py-2">รหัสสินค้า</th>
                    <th className="px-3 py-2">ชื่อสินค้า</th>
                    <th className="px-3 py-2">ประเภท</th>
                    <th className="px-3 py-2">พรีฟอร์ม</th>
                    <th className="px-3 py-2 text-right">โรงเก่า</th>
                    <th className="px-3 py-2 text-right">โรงใหม่</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {preview.products.slice(0, 100).map((p) => (
                    <tr key={p.code} className="hover:bg-slate-50">
                      <td className="px-3 py-2 text-slate-600">{p.category}</td>
                      <td className="px-3 py-2 font-mono-num font-semibold">{p.code}</td>
                      <td className="px-3 py-2">{p.name}</td>
                      <td className="px-3 py-2">{p.inferredType}</td>
                      <td className="px-3 py-2 font-mono-num">{p.preformCode || '-'}</td>
                      <td className="px-3 py-2 text-right font-mono-num">{formatNum(p.oldFactoryQty)}</td>
                      <td className="px-3 py-2 text-right font-mono-num">{formatNum(p.newFactoryQty)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {/* Import Batch History with Undo */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200">
          <h2 className="text-sm font-semibold text-slate-900">
            ประวัติการนำเข้าข้อมูล (สามารถยกเลิกทั้ง Batch ได้)
          </h2>
        </div>
        {importBatches.length === 0 ? (
          <div className="p-6 text-sm text-slate-500">ยังไม่มีประวัติการนำเข้าข้อมูล</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5">เวลาที่นำเข้า</th>
                  <th className="px-4 py-2.5">ชนิด</th>
                  <th className="px-4 py-2.5">ไฟล์</th>
                  <th className="px-4 py-2.5">สรุปรายการ</th>
                  <th className="px-4 py-2.5">สถานะ</th>
                  <th className="px-4 py-2.5 text-right">จัดการ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {importBatches.map((b) => (
                  <tr key={b.id} className="hover:bg-slate-50">
                    <td className="px-4 py-2.5 font-mono-num text-slate-600">
                      {new Date(b.createdAt).toLocaleString('th-TH')}
                    </td>
                    <td className="px-4 py-2.5 font-semibold">{b.fileType}</td>
                    <td className="px-4 py-2.5">{b.fileName}</td>
                    <td className="px-4 py-2.5">{b.summary}</td>
                    <td className="px-4 py-2.5">
                      {b.status === 'COMMITTED' ? (
                        <span className="text-emerald-700 font-semibold">บันทึกแล้ว</span>
                      ) : (
                        <span className="text-slate-400">ยกเลิกแล้ว</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {b.status === 'COMMITTED' && b.fileType !== 'FILE_C' && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleUndo(b.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs text-red-700 hover:bg-red-50 border border-red-200 rounded cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" />
                          ยกเลิกทั้ง Batch
                        </button>
                      )}
                      {b.status === 'UNDONE' && (
                        <span className="text-xs text-slate-400 inline-flex items-center gap-1">
                          <Trash2 className="w-3 h-3" /> ถอดยอดแล้ว
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
