import crypto from 'crypto';
import { readJson, writeJson } from './store.js';
import { bus } from './bus.js';
import { loadConfig } from './config.js';

/** Hệ thống công việc: tạo tay trên giao diện, tự tạo từ cảnh báo, AI trích từ tin nhắn Zalo, hoặc việc con của việc lớn */

export class TaskError extends Error {
    constructor(message, status = 400) {
        super(message);
        this.status = status;
    }
}

export const PRIORITIES = ['high', 'medium', 'low'];
export const STATUSES = ['todo', 'doing', 'done'];
export const SUBTASK_MODES = ['auto', 'manual'];
const MAX_TASKS = 2000;

let tasks = readJson('tasks.json', []);
if (!Array.isArray(tasks)) tasks = [];

function persist() {
    writeJson('tasks.json', tasks);
    bus.emit('tasks', tasks);
}

/** Chế độ đồng bộ trạng thái việc lớn theo việc con ('auto' | 'manual') */
export function cheDoViecConCua(task) {
    if (!task || task.parentId) return 'auto';
    if (SUBTASK_MODES.includes(task.subtaskMode)) return task.subtaskMode;
    return loadConfig().taskDetails?.defaultSubtaskMode === 'manual' ? 'manual' : 'auto';
}

export function viecConCua(parentId) {
    if (!parentId) return [];
    return tasks.filter(t => t.parentId === parentId);
}

function dongBoTrangThaiCha(parentId, now = new Date().toISOString()) {
    if (!parentId) return false;
    const parent = tasks.find(t => t.id === parentId);
    if (!parent || parent.parentId) return false;
    if (cheDoViecConCua(parent) === 'manual') return false;
    const con = tasks.filter(t => t.parentId === parentId);
    if (!con.length) return false;

    const allDone = con.every(c => c.status === 'done');
    const anyActive = con.some(c => c.status === 'done' || c.status === 'doing');
    let nextStatus = parent.status;
    if (allDone) nextStatus = 'done';
    else if (parent.status === 'done') nextStatus = anyActive ? 'doing' : 'todo';
    else if (parent.status === 'todo' && anyActive) nextStatus = 'doing';

    if (nextStatus === parent.status) return false;
    parent.status = nextStatus;
    parent.completedAt = nextStatus === 'done' ? now : null;
    parent.updatedAt = now;
    return true;
}

function validateParentId(taskId, rawParentId) {
    if (rawParentId === undefined) return undefined;
    if (rawParentId === null || rawParentId === '') return null;
    if (typeof rawParentId !== 'string') throw new TaskError('Mã công việc lớn không hợp lệ', 400);
    const pid = rawParentId.trim();
    if (!pid) return null;
    if (taskId && pid === taskId) throw new TaskError('Không thể đặt công việc làm việc con của chính nó', 400);
    const parent = tasks.find(t => t.id === pid);
    if (!parent) throw new TaskError('Không tìm thấy công việc lớn', 404);
    if (parent.parentId) throw new TaskError('Không thể gắn việc con vào một việc con khác — hãy chọn công việc lớn gốc', 400);
    if (taskId && tasks.some(t => t.parentId === taskId)) {
        throw new TaskError('Công việc đang có việc con không thể trở thành việc con của việc khác', 400);
    }
    return pid;
}

/**
 * Chuẩn hóa hạn chót về 'YYYY-MM-DD' hoặc 'YYYY-MM-DDTHH:mm' (giờ máy). Sai định dạng / ngày không tồn tại → null
 */
export function normalizeDue(value) {
    if (typeof value !== 'string' || !value.trim()) return null;
    const m = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?/);
    if (!m) return null;
    const [, y, mo, d, hh, mm] = m;
    if (hh !== undefined && (Number(hh) > 23 || Number(mm) > 59)) return null;
    const date = new Date(Number(y), Number(mo) - 1, Number(d));
    if (date.getFullYear() !== Number(y) || date.getMonth() !== Number(mo) - 1 || date.getDate() !== Number(d)) return null;
    const thisYear = new Date().getFullYear();
    if (Number(y) < thisYear - 1 || Number(y) > thisYear + 5) return null;
    return hh !== undefined ? `${y}-${mo}-${d}T${hh}:${mm}` : `${y}-${mo}-${d}`;
}

function text(value, max, label, required = false) {
    if (value === undefined || value === null) {
        if (required) throw new TaskError(`Thiếu ${label}`);
        return '';
    }
    if (typeof value !== 'string') throw new TaskError(`${label} không hợp lệ`);
    const s = value.trim();
    if (required && !s) throw new TaskError(`Thiếu ${label}`);
    if (s.length > max) throw new TaskError(`${label} quá dài (tối đa ${max} ký tự)`);
    return s;
}

// Chỉ các trường này được sửa từ bên ngoài (id, source, ngày tạo... do máy chủ quản lý)
function applyFields(task, input, isCreate) {
    if (isCreate || 'title' in input) task.title = text(input.title, 200, 'tiêu đề', true);
    if ('note' in input) task.note = text(input.note, 2000, 'ghi chú');
    if ('due' in input) {
        const due = normalizeDue(input.due);
        if (input.due && !due) throw new TaskError('Hạn chót không hợp lệ');
        task.due = due;
        if (!due && !('dueEnd' in input)) task.dueEnd = null;
    }
    if ('dueEnd' in input) {
        const dueEnd = normalizeDue(input.dueEnd);
        if (input.dueEnd && !dueEnd) throw new TaskError('Thời gian kết thúc không hợp lệ');
        task.dueEnd = dueEnd;
    }
    if (task.dueEnd) {
        if (!task.due) throw new TaskError('Phải có ngày bắt đầu trước ngày kết thúc');
        const startDay = task.due.slice(0, 10);
        const endDay = task.dueEnd.slice(0, 10);
        if (endDay < startDay) throw new TaskError('Thời gian kết thúc không được trước thời gian bắt đầu');
        if (endDay === startDay && task.due.includes('T') && task.dueEnd.includes('T') && task.dueEnd.slice(11, 16) < task.due.slice(11, 16)) {
            throw new TaskError('Thời gian kết thúc không được trước thời gian bắt đầu');
        }
    }
    if ('priority' in input) {
        if (!PRIORITIES.includes(input.priority)) throw new TaskError('Mức ưu tiên không hợp lệ');
        task.priority = input.priority;
    }
    if ('status' in input) {
        if (!STATUSES.includes(input.status)) throw new TaskError('Trạng thái không hợp lệ');
        task.status = input.status;
    }
    if ('parentId' in input) {
        task.parentId = validateParentId(isCreate ? null : task.id, input.parentId);
    }
    if ('subtaskMode' in input) {
        if (input.subtaskMode === null || input.subtaskMode === '') {
            delete task.subtaskMode;
        } else if (!SUBTASK_MODES.includes(input.subtaskMode)) {
            throw new TaskError('Chế độ việc con không hợp lệ (auto hoặc manual)', 400);
        } else {
            task.subtaskMode = input.subtaskMode;
        }
    }
    if (task.parentId) delete task.subtaskMode;
}

export function listTasks() {
    return tasks;
}

/**
 * @param {object} input - { title, note?, due?, dueEnd?, priority?, status?, parentId?, subtaskMode? }
 * @param {object} source - do máy chủ tạo: { type: 'manual'|'zalo'|'alert', sender?, content?, dedupeKey?, dedupeKeys?, isTest? }
 * @param {{ boQuaSoanViec?: boolean }} opts
 * @returns {object|null} null nếu đã có việc cùng dedupeKey
 */
export function createTask(input, source = { type: 'manual' }, { boQuaSoanViec = false } = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TaskError('Dữ liệu công việc không hợp lệ');
    if (source.dedupeKey && tasks.some(t => t.source?.dedupeKey === source.dedupeKey
        || (Array.isArray(t.source?.dedupeKeys) && t.source.dedupeKeys.includes(source.dedupeKey)))) return null;
    if (tasks.length >= MAX_TASKS) throw new TaskError('Đã có quá nhiều công việc, hãy xoá bớt việc đã xong');

    const now = new Date().toISOString();
    const task = {
        id: crypto.randomUUID(),
        title: '',
        note: '',
        due: null,
        dueEnd: null,
        priority: 'medium',
        status: 'todo',
        parentId: null,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
        source
    };
    applyFields(task, input, true);
    if (task.status === 'done') task.completedAt = now;
    tasks.push(task);
    if (task.parentId) dongBoTrangThaiCha(task.parentId, now);
    persist();
    if (!boQuaSoanViec) bus.emit('task-created', task);   // soanviec.js: soạn chi tiết cho việc tạo từ Zalo
    return task;
}

/**
 * Tạo hàng loạt công việc con dưới một công việc lớn trong một lần ghi nguyên tử.
 */
export function taoNhieuViecCon(parentId, danhSach, sourceDefault = { type: 'manual' }, { boQuaSoanViec = false } = {}) {
    const parent = tasks.find(t => t.id === parentId);
    if (!parent) throw new TaskError('Không tìm thấy công việc lớn', 404);
    if (parent.parentId) throw new TaskError('Công việc này đang là việc con nên không thể thêm việc con bên dưới', 400);
    if (!Array.isArray(danhSach) || !danhSach.length || danhSach.length > 20) {
        throw new TaskError('Danh sách việc con phải có từ 1 đến 20 mục', 400);
    }
    if (tasks.length + danhSach.length > MAX_TASKS) throw new TaskError('Đã có quá nhiều công việc, hãy xoá bớt việc đã xong');

    const now = new Date().toISOString();
    const batchKeys = new Set();
    const drafts = [];
    for (const item of danhSach) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) throw new TaskError('Dữ liệu việc con không hợp lệ', 400);
        const src = item.source && typeof item.source === 'object' ? item.source : { ...sourceDefault };
        if (src.dedupeKey) {
            if (batchKeys.has(src.dedupeKey) || tasks.some(t => t.source?.dedupeKey === src.dedupeKey
                || (Array.isArray(t.source?.dedupeKeys) && t.source.dedupeKeys.includes(src.dedupeKey)))) continue;
            batchKeys.add(src.dedupeKey);
        }
        const draft = {
            id: crypto.randomUUID(),
            title: '',
            note: '',
            due: null,
            dueEnd: null,
            priority: 'medium',
            status: 'todo',
            parentId: parent.id,
            createdAt: now,
            updatedAt: now,
            completedAt: null,
            source: src
        };
        applyFields(draft, { ...item, parentId: parent.id }, true);
        if (draft.status === 'done') draft.completedAt = now;
        drafts.push(draft);
    }
    if (!drafts.length) return [];
    for (const d of drafts) tasks.push(d);
    dongBoTrangThaiCha(parent.id, now);
    persist();
    if (!boQuaSoanViec) for (const d of drafts) bus.emit('task-created', d);
    return drafts;
}

/**
 * @param {object} opts.boiNguoiDung - sửa từ giao diện: đã sửa tiêu đề / hạn thì AI soạn chi tiết không ghi đè nữa
 * @param {boolean} opts.hoanThanhCon - khi đánh dấu việc lớn xong, đánh dấu xong luôn các việc con còn mở
 */
export function updateTask(id, patch, { boiNguoiDung = false, hoanThanhCon = false } = {}) {
    const task = tasks.find(t => t.id === id);
    if (!task) throw new TaskError('Không tìm thấy công việc', 404);
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new TaskError('Dữ liệu công việc không hợp lệ');

    const oldParentId = task.parentId || null;
    const oldStatus = task.status;
    const oldMode = cheDoViecConCua(task);

    const draft = { ...task };
    applyFields(draft, patch, false);
    const now = new Date().toISOString();
    if (draft.status !== oldStatus) draft.completedAt = draft.status === 'done' ? now : null;
    if (boiNguoiDung && (draft.title !== task.title || draft.due !== task.due || draft.dueEnd !== task.dueEnd)) draft.daSuaTay = true;
    draft.updatedAt = now;

    Object.assign(task, draft);
    if (!('subtaskMode' in draft)) delete task.subtaskMode;

    const newParentId = task.parentId || null;
    const changedParent = newParentId !== oldParentId;
    const changedStatus = task.status !== oldStatus;

    if (hoanThanhCon && !newParentId && task.status === 'done' && changedStatus) {
        for (const c of tasks) {
            if (c.parentId === id && c.status !== 'done') {
                c.status = 'done';
                c.completedAt = now;
                c.updatedAt = now;
            }
        }
    }

    if (changedParent) {
        if (oldParentId) dongBoTrangThaiCha(oldParentId, now);
        if (newParentId) dongBoTrangThaiCha(newParentId, now);
    } else if (newParentId && changedStatus) {
        dongBoTrangThaiCha(newParentId, now);
    } else if (!newParentId && !changedStatus && cheDoViecConCua(task) === 'auto' && oldMode === 'manual') {
        dongBoTrangThaiCha(task.id, now);
    }

    persist();
    return task;
}

/**
 * Gắn phần chi tiết AI soạn (soanviec.js). title / due chỉ đổi khi được truyền vào (đã kiểm tra quyền đổi ở soanviec.js).
 * @param {{ chiTiet: object, title?: string, due?: string, dueEnd?: string|null }} input
 */
export function ganChiTiet(id, { chiTiet, title, due, dueEnd }) {
    const task = tasks.find(t => t.id === id);
    if (!task) throw new TaskError('Không tìm thấy công việc', 404);
    const draft = { ...task };
    const doi = {};
    if (title !== undefined) doi.title = title;
    if (due !== undefined) doi.due = due;
    if (dueEnd !== undefined) doi.dueEnd = dueEnd;
    applyFields(draft, doi, false);
    draft.chiTiet = chiTiet;
    draft.updatedAt = new Date().toISOString();
    Object.assign(task, draft);
    persist();
    return task;
}

/**
 * Gộp nhiều công việc cũ (soanviec.js): XOÁ toàn bộ các việc cũ trong `cuIds` và TẠO MỘT công việc mới hoàn chỉnh
 * (id mới, nội dung + chi tiết đã tổng hợp từ các việc cũ) trong một lần ghi nguyên tử.
 * Việc khác đang nối với bất kỳ việc cũ nào đều tự động chuyển sang nối với việc mới (không phát lại task-created).
 * Nếu gộp các việc lớn có việc con → việc con chuyển sang việc mới; nếu gộp các việc con cùng cha → giữ nguyên việc cha.
 */
export function gopTaoViecMoi(cuIds, input, source = { type: 'zalo' }) {
    const ids = [...new Set((Array.isArray(cuIds) ? cuIds : []).filter(id => typeof id === 'string' && id.trim()))];
    if (ids.length < 2) throw new TaskError('Cần ít nhất 2 công việc để gộp', 400);
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TaskError('Dữ liệu công việc không hợp lệ');

    const cuSet = new Set(ids);
    const cuTasks = ids.map(id => tasks.find(t => t.id === id));
    if (cuTasks.some(t => !t)) throw new TaskError('Không tìm thấy công việc để gộp', 404);

    const survivingChildren = tasks.filter(t => !cuSet.has(t.id) && t.parentId && cuSet.has(t.parentId));
    const oldParents = [...new Set(cuTasks.map(t => t.parentId || null))];
    const sharedParentId = survivingChildren.length === 0 && oldParents.length === 1 && oldParents[0] && !cuSet.has(oldParents[0])
        ? oldParents[0]
        : null;
    const affectedOldParents = [...new Set(cuTasks.map(t => t.parentId).filter(pid => pid && !cuSet.has(pid)))];

    const now = new Date().toISOString();
    const draft = {
        id: crypto.randomUUID(),
        title: '',
        note: '',
        due: null,
        dueEnd: null,
        priority: 'medium',
        status: 'todo',
        parentId: sharedParentId,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
        source: source && typeof source === 'object' ? source : { type: 'zalo' }
    };
    if (survivingChildren.length && cuTasks.some(t => t.subtaskMode) && cuTasks.every(t => !t.subtaskMode || t.subtaskMode === 'manual')) {
        draft.subtaskMode = 'manual';
    }
    applyFields(draft, input, true);
    if (survivingChildren.length) draft.parentId = null;
    if (draft.status === 'done') draft.completedAt = now;
    if (input.chiTiet && typeof input.chiTiet === 'object') draft.chiTiet = input.chiTiet;
    const extraLinks = Array.isArray(input.lienQuan) ? input.lienQuan : [];
    const oldLinks = cuTasks.flatMap(t => t.lienQuan || []);
    draft.lienQuan = [...new Set([...oldLinks, ...extraLinks])].filter(id => !cuSet.has(id) && id !== draft.id);

    for (let i = tasks.length - 1; i >= 0; i--) {
        if (cuSet.has(tasks[i].id)) tasks.splice(i, 1);
    }
    const conLai = new Set(tasks.map(t => t.id));
    draft.lienQuan = draft.lienQuan.filter(id => conLai.has(id));
    for (const t of tasks) {
        if (t.lienQuan?.some(id => cuSet.has(id))) {
            t.lienQuan = [...new Set(t.lienQuan.map(id => (cuSet.has(id) ? draft.id : id)))].filter(id => id !== t.id);
        }
    }
    for (const c of survivingChildren) {
        c.parentId = draft.id;
        c.updatedAt = now;
    }
    tasks.push(draft);
    for (const pid of affectedOldParents) dongBoTrangThaiCha(pid, now);
    if (survivingChildren.length) dongBoTrangThaiCha(draft.id, now);
    persist();
    return draft;
}

/** Nối hai việc liên quan (cùng chủ đề / dự án) — cả hai chiều */
export function noiLienQuan(idA, idB) {
    const a = tasks.find(t => t.id === idA);
    const b = tasks.find(t => t.id === idB);
    if (!a || !b || idA === idB) throw new TaskError('Không tìm thấy công việc để nối', 404);
    a.lienQuan = [...new Set([...(a.lienQuan || []), idB])];
    b.lienQuan = [...new Set([...(b.lienQuan || []), idA])];
    persist();
}

export function deleteTask(id, { xoaViecCon = false } = {}) {
    const index = tasks.findIndex(t => t.id === id);
    if (index === -1) throw new TaskError('Không tìm thấy công việc', 404);
    const task = tasks[index];
    const oldParentId = task.parentId || null;
    const now = new Date().toISOString();
    const con = tasks.filter(t => t.parentId === id);

    let deletedIds;
    if (xoaViecCon && con.length) {
        const delSet = new Set([id, ...con.map(c => c.id)]);
        deletedIds = [...delSet];
        for (let i = tasks.length - 1; i >= 0; i--) {
            if (delSet.has(tasks[i].id)) tasks.splice(i, 1);
        }
        for (const t of tasks) {
            if (t.lienQuan?.some(x => delSet.has(x))) t.lienQuan = t.lienQuan.filter(x => !delSet.has(x));
        }
    } else {
        deletedIds = [id];
        tasks.splice(index, 1);
        for (const c of con) {
            c.parentId = null;
            c.updatedAt = now;
        }
        for (const t of tasks) if (t.lienQuan?.includes(id)) t.lienQuan = t.lienQuan.filter(x => x !== id);
    }
    if (oldParentId) dongBoTrangThaiCha(oldParentId, now);
    persist();
    return { deletedIds };
}
