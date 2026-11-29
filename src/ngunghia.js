import { removeVietnameseTones } from './filter.js';

/**
 * Mở rộng từ đồng nghĩa & tương đồng ngữ nghĩa cho tiếng Việt không cần gọi mạng.
 * Phục vụ tìm kiếm ngữ nghĩa (kho.timTinLienQuan, trợ lý tim_lien_quan):
 * VD "đóng phí lớp" ↔ "nộp tiền quỹ", "học phí", "quỹ lớp", "thu chi"...
 */

export const CUM_DONG_NGHIA = [
    {
        id: 'tai_chinh',
        cum: [
            'phi lop', 'dong phi', 'tien quy', 'quy lop', 'dong quy', 'thu quy', 'hoc phi', 'tien hoc',
            'nop tien', 'dong tien', 'dong gop', 'hoa don', 'bien lai', 'phieu thu', 'chuyen khoan',
            'thanh toan', 'thu chi', 'chi tieu', 'tien an', 'tien xe', 'dong gop quy',
            'khoan thu', 'le phi', 'nop ve', 'thu phi', 'dong phuc', 'boi duong', 'nop phi', 'tien trai', 'hau can'
        ],
        neo: ['stk', 'chuyenkhoan', 'hocphi', 'tienquy', 'quylop', 'hoadon', 'khoanthu', 'lephi', 'bhyt']
    },
    {
        id: 'thi_cu',
        cum: [
            'kiem tra', 'bai kiem tra', 'bai kt', 'kt 15 phut', 'kt 1 tiet', 'thi thu', 'thi cu',
            'giua ky', 'giua ki', 'cuoi ky', 'cuoi ki', 'on tap', 'de cuong', 'de thi',
            'lich thi', 'phong thi', 'so bao danh', 'diem thi', 'cham bai', 'thi van dap',
            'may tinh cam tay'
        ],
        neo: ['sbd', 'decuong', 'lichthi', 'dethi', 'kt', '1t', 'mtct']
    },
    {
        id: 'lich_giang_day',
        cum: [
            'thoi khoa bieu', 'lich giang day', 'phan cong giang day', 'giang day', 'lich hoc',
            'lich day', 'hoc bu', 'day bu', 'lich thi'
        ],
        neo: ['tkb', 'thoikhoabieu', 'hocbu', 'giangday']
    },
    {
        id: 'lich_hoc',
        cum: [
            'doi lich', 'chuyen lich', 'nghi hoc', 'chuyen tiet', 'doi tiet', 'giang duong',
            'phong hoc', 'tiet hoc', 'mon hoc', 'ca hoc', 'truc nhat', 'lich truc'
        ],
        neo: ['lichtruc', 'doilich', 'phonghoc']
    },
    {
        id: 'hop_hanh',
        cum: [
            'hop phu huynh', 'cuoc hop', 'lich hop', 'hop nhom', 'hop lop', 'gap mat', 'lien hoan',
            'hoi nghi', 'hoi thao', 'su kien', 'chao co', 'sinh hoat lop', 'tong ket'
        ],
        neo: ['phhs', 'offline', 'meeting']
    },
    {
        id: 'bai_tap',
        cum: [
            'bai tap', 'bai tap ve nha', 'han nop', 'nop bai', 'thuyet trinh', 'bao cao',
            'do an', 'tieu luan', 'nhom lam bai', 'phan cong', 'giao bai', 'lam slide', 'chot danh sach', 'dang ky'
        ],
        neo: ['btvn', 'bt', 'deadline', 'slide', 'slides']
    },
    {
        id: 'ky_yeu_chup_anh',
        cum: [
            'ky yeu', 'chup anh', 'anh ngoai khoa', 'cuoi cap', 'ao dai', 'tho anh', 'anh lop', 'chup ky yeu'
        ],
        neo: ['kyyeu', 'photobook']
    },
    {
        id: 'van_nghe_san_khau',
        cum: [
            'van nghe', 'tiet muc', 'nhac nen', 'man hinh led', 'hat mua', 'dong dien', 'chay thu', 'tong duyet', 'san khau', 'am thanh'
        ],
        neo: ['mp3', 'led']
    },
    {
        id: 'trang_tri_su_kien',
        cum: [
            'khau hieu', 'bang ron', 'backdrop', 'phong nen', 'treo phong', 'trang tri san khau', 'cong chinh'
        ],
        neo: ['banner', 'backdrop']
    },
    {
        id: 'diem_so',
        cum: [
            'bang diem', 'ket qua hoc tap', 'diem so', 'diem tong ket', 'diem trung binh',
            'hoc luc', 'hanh kiem', 'xep loai', 'hoc ba', 'phuc khao', 'tra cuu diem'
        ],
        neo: ['gpa', 'hocba']
    },
    {
        id: 'su_co',
        cum: [
            'sap server', 'sap web', 'loi he thong', 'su co', 'mat ket noi', 'khong truy cap duoc',
            'hong may', 'bao tri', 'cup dien', 'mat dien', 'mat mang', 'treo may', 'khan cap'
        ],
        neo: ['critical', 'emergency', 'downtime', 'outage', 'urgent']
    },
    {
        id: 'nghi_phep',
        cum: [
            'xin nghi', 'nghi phep', 'nghi om', 'bi om', 'benh vien', 'kham benh', 'di kham',
            'nhap vien', 'cap cuu', 'don xin nghi', 'vang mat'
        ],
        neo: ['xinphep', 'nghiom']
    },
    {
        id: 'giay_to',
        cum: [
            'ho so', 'giay to', 'giay xac nhan', 'don xin', 'can cuoc', 'the sinh vien',
            'the hoc sinh', 'thu tuc', 'dang ky', 'giay kham suc khoe', 'ho chieu', 'bao hiem y te'
        ],
        neo: ['cccd', 'cmnd', 'mssv', 'bhyt']
    },
    {
        id: 'giao_nhan',
        cum: [
            'giao hang', 'don hang', 'van don', 'lay do', 'nhan hang', 'mua ho', 'dat do', 'ship hang'
        ],
        neo: ['shipper', 'tracking']
    }
];

const THU_TRONG_TUAN = { '2': 'thu hai', '3': 'thu ba', '4': 'thu tu', '5': 'thu nam', '6': 'thu sau', '7': 'thu bay' };
const VIET_TAT_SANG_DU = [
    [/(?:^| )th([2-7])(?= |$)/g, (_, n) => ` th${n} ${THU_TRONG_TUAN[n]}`],
    [/(?:^| )p\s*(\d{2,4})(?= |$)/g, (_, n) => ` p${n} phong ${n}`],
    [/(?:^| )kt(?= |$)/g, ' kt kiem tra'],
    [/(?:^| )1t(?= |$)/g, ' 1t 1 tiet'],
    [/(?:^| )15p(?= |$)/g, ' 15p 15 phut'],
    [/(?:^| )mtct(?= |$)/g, ' mtct may tinh cam tay'],
    [/(?:^| )bhyt(?= |$)/g, ' bhyt bao hiem y te'],
    [/(?:^| )tkb(?= |$)/g, ' tkb thoi khoa bieu'],
    [/(?:^| )btvn(?= |$)/g, ' btvn bai tap ve nha'],
    [/(?:^| )phhs(?= |$)/g, ' phhs phu huynh hoc sinh'],
    [/(?:^| )ph(?= |$)/g, ' ph phu huynh'],
    [/(?:^| )gvcn(?= |$)/g, ' gvcn giao vien chu nhiem'],
    [/(?:^| )bcs(?= |$)/g, ' bcs ban can su'],
    [/(?:^| )stk(?= |$)/g, ' stk so tai khoan'],
    [/(?:^| )ck(?= |$)/g, ' ck chuyen khoan'],
    [/(?:^| )ae(?= |$)/g, ' ae anh em']
];
const DU_SANG_VIET_TAT = [
    ['kiem tra', ['kt']],
    ['1 tiet', ['1t']],
    ['15 phut', ['15p']],
    ['may tinh', ['mtct']],
    ['bao hiem y te', ['bhyt']],
    ['thoi khoa bieu', ['tkb']],
    ['bai tap', ['btvn', 'bt']],
    ['phu huynh', ['phhs', 'ph']],
    ['giao vien chu nhiem', ['gvcn']],
    ['ban can su', ['bcs']],
    ['so tai khoan', ['stk']],
    ['chuyen khoan', ['ck']],
    ['thu hai', ['th2']],
    ['thu 2', ['th2']],
    ['thu ba', ['th3']],
    ['thu 3', ['th3']],
    ['thu tu', ['th4']],
    ['thu 4', ['th4']],
    ['thu nam', ['th5']],
    ['thu 5', ['th5']],
    ['thu sau', ['th6']],
    ['thu 6', ['th6']],
    ['thu bay', ['th7']],
    ['thu 7', ['th7']]
];

/** Bổ sung dạng đầy đủ của viết tắt / teencode vào chuỗi đã chuẩn hoá mà vẫn giữ nguyên token gốc */
export function chuanHoaVietTat(normStr) {
    let out = String(normStr || '').trim();
    if (!out) return '';
    for (const [re, rep] of VIET_TAT_SANG_DU) {
        out = out.replace(re, rep);
    }
    return out.replace(/\s+/g, ' ').trim();
}

const TU_DEM = new Set([
    'va', 'la', 'co', 'cua', 'cho', 'cac', 'nhung', 'mot', 'nay', 'do', 'kia', 'voi', 'de', 'khi',
    'nhe', 'nha', 'oi', 'em', 'anh', 'chi', 'ban', 'toi', 'minh', 'duoc', 'khong', 'ko', 'k', 'roi',
    'se', 'da', 'dang', 'cung', 'nhu', 'ma', 'tu', 'den', 'ra', 'vao', 've', 'gi', 'nao', 'sao',
    'ai', 'dau', 'the', 'vay', 'hay', 'hoac', 'tai', 'vi', 'nen', 'thi', 'o', 'tren', 'duoi', 'trong',
    'ngoai', 'cac', 'nhieu', 'it', 'moi', 'cu', 'can', 'phai', 'chua', 'roi', 'ay', 'nay'
]);

export function chuanHoaVanBan(s) {
    return removeVietnameseTones(String(s ?? ''))
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

export function tachTu(s) {
    return chuanHoaVanBan(s).split(' ').filter(Boolean);
}

const BIEN_CHU = (w) => new RegExp(`(?:^| )${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?: |$)`);

// Chỉ số từ khóa từng cụm để nhận diện câu đồng nghĩa ngay cả khi đảo trật tự từ (vd "phí đóng cho lớp")
const CUM_INDEX = CUM_DONG_NGHIA.map(g => {
    const tuCum = new Set();
    const phraseWordSets = [];
    for (const c of g.cum) {
        const ws = c.split(' ').filter(w => w.length >= 2 && !TU_DEM.has(w));
        if (ws.length >= 2) phraseWordSets.push(ws);
        for (const w of ws) tuCum.add(w);
    }
    return {
        ...g,
        reCum: g.cum.map(BIEN_CHU),
        setNeo: new Set(g.neo),
        tuCum,
        phraseWordSets
    };
});

/** Mở rộng truy vấn sang các cụm từ đồng nghĩa + viết tắt cùng chủ đề */
export function moRongTruyVan(chu) {
    const normRaw = chuanHoaVanBan(chu);
    if (!normRaw) {
        return { norm: '', origTokens: [], contentTokens: [], phrases: [], neoTokens: [], clusters: [], ftsQuery: null };
    }
    const norm = chuanHoaVietTat(normRaw);
    const origTokens = [...new Set(norm.split(' ').filter(Boolean))].slice(0, 20);
    const contentTokens = origTokens.filter(w => w.length >= 2 && !TU_DEM.has(w));
    const contentSet = new Set(contentTokens);
    const padded = ` ${norm} `;

    const matchedClusters = [];
    const phrases = new Set();
    const neoTokens = new Set();

    for (const [fullPhrase, abbrs] of DU_SANG_VIET_TAT) {
        if (padded.includes(` ${fullPhrase} `)) {
            for (const a of abbrs) neoTokens.add(a);
        }
    }
    for (const m of norm.matchAll(/(?:^| )phong (\d{2,4})(?= |$)/g)) {
        neoTokens.add(`p${m[1]}`);
    }

    for (const g of CUM_INDEX) {
        const hitPhrase = g.reCum.some(re => re.test(padded));
        const hitNeo = origTokens.some(w => g.setNeo.has(w));
        let tuChung = 0;
        let matchOnePhraseBag = false;
        if (!hitPhrase && !hitNeo && contentTokens.length >= 2) {
            matchOnePhraseBag = g.phraseWordSets.some(ws => ws.every(w => contentSet.has(w)));
            if (!matchOnePhraseBag) {
                for (const w of contentTokens) if (g.tuCum.has(w)) tuChung++;
            }
        }
        if (hitPhrase || hitNeo || matchOnePhraseBag || tuChung >= 3) {
            matchedClusters.push(g.id);
            for (const c of g.cum) phrases.add(c);
            for (const n of g.neo) neoTokens.add(n);
        }
    }

    const parts = [];
    const seen = new Set();
    const pushPart = (ftsTerm) => {
        if (seen.has(ftsTerm)) return false;
        seen.add(ftsTerm);
        parts.push(ftsTerm);
        return true;
    };

    for (const w of origTokens) pushPart(`"${w}"`);
    // Ưu tiên thêm từ neo viết tắt trước rồi đến cụm đồng nghĩa (tổng ≤ 56 điều kiện để FTS5 luôn nhanh)
    for (const n of neoTokens) {
        if (parts.length >= 36) break;
        pushPart(`"${n}"`);
    }
    for (const p of phrases) {
        if (parts.length >= 56) break;
        pushPart(`"${p}"`);
    }

    return {
        norm,
        origTokens,
        contentTokens,
        phrases: [...phrases],
        neoTokens: [...neoTokens],
        clusters: matchedClusters,
        ftsQuery: parts.length ? parts.join(' OR ') : null
    };
}

function trigramSet(norm) {
    const s = norm.replace(/\s+/g, '');
    const out = new Set();
    if (!s) return out;
    if (s.length <= 3) {
        out.add(s);
        return out;
    }
    for (let i = 0; i <= s.length - 3; i++) out.add(s.slice(i, i + 3));
    return out;
}

/** Độ tương đồng ký tự Dice trên tập 3-gram (chịu được lỗi gõ dính/gõ nhầm nhẹ) */
export function trigramDice(aNorm, bNorm) {
    if (!aNorm || !bNorm) return 0;
    const sa = trigramSet(aNorm);
    const sb = trigramSet(bNorm);
    if (!sa.size || !sb.size) return 0;
    let giao = 0;
    for (const g of sa) if (sb.has(g)) giao++;
    return (2 * giao) / (sa.size + sb.size);
}

/** Đếm số từ khoá/cụm đồng nghĩa khớp trong văn bản đã bỏ dấu (tự mở rộng viết tắt/teencode) */
export function diemNguNghia(vanBanKhongDau, expanded) {
    const norm = chuanHoaVietTat(chuanHoaVanBan(vanBanKhongDau));
    if (!norm || !expanded?.norm) return 0;
    const padded = ` ${norm} `;
    const tokenSet = new Set(norm.split(' ').filter(Boolean));

    let origHit = 0;
    const targetTokens = expanded.contentTokens.length ? expanded.contentTokens : expanded.origTokens;
    for (const w of targetTokens) {
        if (tokenSet.has(w)) origHit++;
    }

    let phraseHit = 0;
    for (const p of expanded.phrases) {
        if (padded.includes(` ${p} `)) phraseHit++;
    }
    for (const n of expanded.neoTokens) {
        if (tokenSet.has(n)) phraseHit++;
    }

    const tri = trigramDice(expanded.norm, norm.slice(0, 300));
    return origHit * 2.5 + phraseHit * 1.8 + tri * 1.2;
}
