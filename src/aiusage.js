import fs from 'fs';
import { moKho } from './kho.js';
import { loadConfig } from './config.js';
import { bus } from './bus.js';
import { logger, LOG_FILES } from './logger.js';

/**
 * Thống kê & giới hạn ngân sách sử dụng AI (bảng ai_usage trong data/kho.sqlite).
 * - Mọi lượt gọi OpenRouter trong ai.js & llm.js đều ghi lại token, chi phí ($), độ trễ, thành công / lỗi.
 * - Giới hạn ngân sách ngày (ai.budget.dailyUsd) & tháng (ai.budget.monthlyUsd); 0 = không giới hạn.
 * - Khi bật, đọc một lần các dòng chi phí lịch sử trong logs/app.log để giữ số liệu tích luỹ.
 */

const pad = n => String(n).padStart(2, '0');
export const ngayDiaPhuong = (ts = Date.now()) => {
    const d = new Date(ts);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
export const thangDiaPhuong = (ts = Date.now()) => {
    const d = new Date(ts);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
};

const ROUND6 = (n) => Math.round((Number(n) || 0) * 1e6) / 1e6;

const DONG_CHI_PHI = /^\[(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})\] \[INFO\] \[([^\]]+)\] (\S+) @(.+?) — (\d+|\?)→(\d+|\?) token, \$([0-9.]+)(?:, ([0-9.]+)s)?/u;

/** Tách các dòng ghi chi phí AI từ nội dung logs/app.log */
export function tachChiPhiTuLog(chu) {
    const out = [];
    for (const dong of String(chu || '').split(/\r?\n/)) {
        const m = dong.match(DONG_CHI_PHI);
        if (!m) continue;
        const luc = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
        if (!Number.isFinite(luc)) continue;
        out.push({
            luc,
            ngay: `${m[1]}-${m[2]}-${m[3]}`,
            thang: `${m[1]}-${m[2]}`,
            tag: m[7].slice(0, 60),
            model: m[8].slice(0, 120),
            provider: m[9].slice(0, 80),
            promptTokens: m[10] === '?' ? 0 : Math.max(0, Number(m[10]) || 0),
            completionTokens: m[11] === '?' ? 0 : Math.max(0, Number(m[11]) || 0),
            cost: Math.max(0, Number(m[12]) || 0),
            latencyMs: m[13] ? Math.max(0, Math.round(Number(m[13]) * 1000)) : 0,
            ok: 1,
            error: ''
        });
    }
    return out;
}

/** Nạp các dòng chi phí lịch sử từ logs/app.log vào ai_usage (một lần duy nhất, an toàn khi chạy lại) */
export function nhapTuAppLog({ logFile = LOG_FILES.app, force = false } = {}) {
    const d = moKho();
    if (!force && d.prepare('SELECT gia_tri FROM meta WHERE khoa = ?').get('da_nap_ai_usage')) return 0;
    let raw = '';
    try {
        raw = fs.readFileSync(logFile, 'utf-8');
    } catch (e) {
        if (e.code !== 'ENOENT') logger.warn(`[AI Usage] Không đọc được log cũ: ${e.message}`);
        if (!force) {
            d.prepare('INSERT INTO meta (khoa, gia_tri) VALUES (?, ?) ON CONFLICT(khoa) DO UPDATE SET gia_tri = excluded.gia_tri')
                .run('da_nap_ai_usage', new Date().toISOString());
        }
        return 0;
    }
    const ds = tachChiPhiTuLog(raw);
    let inserted = 0;
    d.exec('BEGIN');
    try {
        const existsStmt = d.prepare('SELECT 1 FROM ai_usage WHERE luc = ? AND tag = ? AND model = ? AND ABS(cost - ?) < 1e-9 LIMIT 1');
        const ins = d.prepare(`INSERT INTO ai_usage
            (luc, ngay, thang, tag, model, provider, prompt_tokens, completion_tokens, cost, latency_ms, ok, error)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
        for (const r of ds) {
            if (existsStmt.get(r.luc, r.tag, r.model, r.cost)) continue;
            ins.run(r.luc, r.ngay, r.thang, r.tag, r.model, r.provider, r.promptTokens, r.completionTokens, r.cost, r.latencyMs, r.ok, r.error);
            inserted++;
        }
        d.prepare('INSERT INTO meta (khoa, gia_tri) VALUES (?, ?) ON CONFLICT(khoa) DO UPDATE SET gia_tri = excluded.gia_tri')
            .run('da_nap_ai_usage', new Date().toISOString());
        d.exec('COMMIT');
    } catch (e) {
        d.exec('ROLLBACK');
        throw e;
    }
    if (inserted) logger.info(`[AI Usage] Đã nạp ${inserted} lượt gọi AI từ log cũ vào kho`);
    return inserted;
}

/** Ghi một lượt gọi AI (thành công hoặc lỗi) vào bảng ai_usage */
export function ghiAiUsage({
    luc = Date.now(),
    tag = 'AI',
    model = '',
    provider = '',
    promptTokens = 0,
    completionTokens = 0,
    cost = 0,
    latencyMs = 0,
    ok = true,
    error = ''
} = {}, { emit = true } = {}) {
    try {
        const ts = Number(luc) > 0 ? Number(luc) : Date.now();
        const ngay = ngayDiaPhuong(ts);
        const thang = ngay.slice(0, 7);
        moKho().prepare(`INSERT INTO ai_usage
            (luc, ngay, thang, tag, model, provider, prompt_tokens, completion_tokens, cost, latency_ms, ok, error)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(
                ts,
                ngay,
                thang,
                String(tag || 'AI').slice(0, 60),
                String(model || '').slice(0, 120),
                String(provider || '').slice(0, 80),
                Math.max(0, Math.round(Number(promptTokens) || 0)),
                Math.max(0, Math.round(Number(completionTokens) || 0)),
                Math.max(0, Number(cost) || 0),
                Math.max(0, Math.round(Number(latencyMs) || 0)),
                ok ? 1 : 0,
                String(error || '').slice(0, 400)
            );
        if (emit) bus.emit('ai-usage', thongKeAiUsage());
    } catch (e) {
        logger.warn(`[AI Usage] Không ghi được thống kê AI: ${e.message}`);
    }
}

/** Kiểm tra ngân sách AI theo ngày / tháng */
export function kiemTraNganSach(cfg = loadConfig(), now = Date.now()) {
    const budget = cfg?.ai?.budget || {};
    const dailyUsd = Math.max(0, Number(budget.dailyUsd) || 0);
    const monthlyUsd = Math.max(0, Number(budget.monthlyUsd) || 0);
    try {
        const d = moKho();
        const ngay = ngayDiaPhuong(now);
        const thang = ngay.slice(0, 7);
        const ngayUsd = ROUND6(d.prepare('SELECT COALESCE(SUM(cost), 0) AS c FROM ai_usage WHERE ngay = ?').get(ngay)?.c);
        const thangUsd = ROUND6(d.prepare('SELECT COALESCE(SUM(cost), 0) AS c FROM ai_usage WHERE thang = ?').get(thang)?.c);
        if (dailyUsd > 0 && ngayUsd >= dailyUsd) {
            return {
                ok: false,
                lyDo: `Đã chạm ngân sách AI trong ngày ($${ngayUsd.toFixed(4)} / $${dailyUsd}) → tạm dừng gọi AI`,
                ngayUsd, thangUsd, dailyUsd, monthlyUsd
            };
        }
        if (monthlyUsd > 0 && thangUsd >= monthlyUsd) {
            return {
                ok: false,
                lyDo: `Đã chạm ngân sách AI trong tháng ($${thangUsd.toFixed(4)} / $${monthlyUsd}) → tạm dừng gọi AI`,
                ngayUsd, thangUsd, dailyUsd, monthlyUsd
            };
        }
        return { ok: true, lyDo: '', ngayUsd, thangUsd, dailyUsd, monthlyUsd };
    } catch {
        return { ok: true, lyDo: '', ngayUsd: 0, thangUsd: 0, dailyUsd, monthlyUsd };
    }
}

const tomTatHang = (row, key, val) => ({
    [key]: val,
    calls: Number(row?.calls) || 0,
    errors: Number(row?.errors) || 0,
    promptTokens: Number(row?.promptTokens) || 0,
    completionTokens: Number(row?.completionTokens) || 0,
    cost: ROUND6(row?.cost),
    avgLatencyMs: Math.round(Number(row?.avgLatencyMs) || 0)
});

/** Tổng hợp số liệu AI cho giao diện Tổng quan & API /api/ai/usage */
export function thongKeAiUsage({ ngayLimit = 14, now = Date.now(), cfg = loadConfig() } = {}) {
    const d = moKho();
    const ngay = ngayDiaPhuong(now);
    const thang = ngay.slice(0, 7);

    const todayRow = d.prepare(`SELECT COUNT(*) AS calls, SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS errors,
        COALESCE(SUM(prompt_tokens), 0) AS promptTokens, COALESCE(SUM(completion_tokens), 0) AS completionTokens,
        COALESCE(SUM(cost), 0) AS cost, COALESCE(AVG(CASE WHEN latency_ms > 0 THEN latency_ms END), 0) AS avgLatencyMs
        FROM ai_usage WHERE ngay = ?`).get(ngay);
    const monthRow = d.prepare(`SELECT COUNT(*) AS calls, SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS errors,
        COALESCE(SUM(prompt_tokens), 0) AS promptTokens, COALESCE(SUM(completion_tokens), 0) AS completionTokens,
        COALESCE(SUM(cost), 0) AS cost, COALESCE(AVG(CASE WHEN latency_ms > 0 THEN latency_ms END), 0) AS avgLatencyMs
        FROM ai_usage WHERE thang = ?`).get(thang);
    const totalRow = d.prepare(`SELECT COUNT(*) AS calls, SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS errors,
        COALESCE(SUM(prompt_tokens), 0) AS promptTokens, COALESCE(SUM(completion_tokens), 0) AS completionTokens,
        COALESCE(SUM(cost), 0) AS cost FROM ai_usage`).get();

    const byTag = d.prepare(`SELECT tag, COUNT(*) AS calls, SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS errors,
        COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS tokens,
        COALESCE(SUM(cost), 0) AS cost, COALESCE(AVG(CASE WHEN latency_ms > 0 THEN latency_ms END), 0) AS avgLatencyMs
        FROM ai_usage WHERE thang = ? GROUP BY tag ORDER BY cost DESC, calls DESC LIMIT 10`).all(thang)
        .map(r => ({
            tag: r.tag || 'AI',
            calls: Number(r.calls) || 0,
            errors: Number(r.errors) || 0,
            tokens: Number(r.tokens) || 0,
            cost: ROUND6(r.cost),
            avgLatencyMs: Math.round(Number(r.avgLatencyMs) || 0)
        }));

    const byModel = d.prepare(`SELECT model, COUNT(*) AS calls, SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS errors,
        COALESCE(SUM(cost), 0) AS cost FROM ai_usage WHERE thang = ? AND model != ''
        GROUP BY model ORDER BY cost DESC, calls DESC LIMIT 8`).all(thang)
        .map(r => ({
            model: r.model,
            calls: Number(r.calls) || 0,
            errors: Number(r.errors) || 0,
            cost: ROUND6(r.cost)
        }));

    const soNgay = Math.max(1, Math.min(Number(ngayLimit) || 14, 60));
    const tuNgay = ngayDiaPhuong(now - (soNgay - 1) * 86400000);
    const dailyRows = d.prepare(`SELECT ngay, COUNT(*) AS calls, SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS errors,
        COALESCE(SUM(cost), 0) AS cost FROM ai_usage WHERE ngay >= ? GROUP BY ngay ORDER BY ngay`).all(tuNgay);
    const dailyMap = new Map(dailyRows.map(r => [r.ngay, r]));
    const daily = [];
    for (let i = soNgay - 1; i >= 0; i--) {
        const k = ngayDiaPhuong(now - i * 86400000);
        const r = dailyMap.get(k);
        daily.push({
            ngay: k,
            calls: Number(r?.calls) || 0,
            errors: Number(r?.errors) || 0,
            cost: ROUND6(r?.cost)
        });
    }

    const recentErrors = d.prepare('SELECT luc, tag, model, error FROM ai_usage WHERE ok = 0 ORDER BY luc DESC LIMIT 5').all();
    const nganSach = kiemTraNganSach(cfg, now);
    const today = tomTatHang(todayRow, 'ngay', ngay);
    const month = tomTatHang(monthRow, 'thang', thang);

    return {
        today,
        month,
        total: {
            calls: Number(totalRow?.calls) || 0,
            errors: Number(totalRow?.errors) || 0,
            promptTokens: Number(totalRow?.promptTokens) || 0,
            completionTokens: Number(totalRow?.completionTokens) || 0,
            cost: ROUND6(totalRow?.cost)
        },
        budget: {
            dailyUsd: nganSach.dailyUsd,
            monthlyUsd: nganSach.monthlyUsd,
            dailyPct: nganSach.dailyUsd > 0 ? Math.min(999, Math.round((today.cost / nganSach.dailyUsd) * 1000) / 10) : null,
            monthlyPct: nganSach.monthlyUsd > 0 ? Math.min(999, Math.round((month.cost / nganSach.monthlyUsd) * 1000) / 10) : null,
            blocked: !nganSach.ok,
            lyDo: nganSach.lyDo
        },
        byTag,
        byModel,
        daily,
        recentErrors
    };
}
