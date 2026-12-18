import * as pdfjsLib from "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs";

pdfjsLib.GlobalWorkerOptions.workerSrc =
  "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs";

const MOBILE_PAGE_SIZE = 10;
const JSON_BASE_PATH = "../data/json";
const ROOT_BASE_PATH = "..";

const searchInput = document.getElementById("searchInput");
const statusText = document.getElementById("statusText");
const resultsList = document.getElementById("resultsList");

const detailLayer = document.getElementById("detailLayer");
const detailBody = document.getElementById("detailBody");
const closeDetailBtn = document.getElementById("closeDetailBtn");
const viewerTitle = document.getElementById("viewerTitle");
const viewerPageInfo = document.getElementById("viewerPageInfo");
const canvas = document.getElementById("pdfCanvas");
const ctx = canvas.getContext("2d");
const textLayerDiv = document.getElementById("textLayer");

const zoomOutBtn = document.getElementById("zoomOutBtn");
const zoomInBtn = document.getElementById("zoomInBtn");
const zoomFitBtn = document.getElementById("zoomFitBtn");
const zoomResetBtn = document.getElementById("zoomResetBtn");
const zoomLabel = document.getElementById("zoomLabel");

let allBlocks = [];
let currentQuery = "";
let currentMatchedResults = [];
let renderedCount = 0;

let currentPdfDoc = null;
let currentPdfUrl = "";
let activeViewState = null;
let manualScale = null;
let lastRenderedScale = 1.0;

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildSnippet(text, query) {
  const idx = text.toLowerCase().indexOf(query.toLowerCase());
  if (idx === -1) return escapeHtml(text.slice(0, 120)) + (text.length > 120 ? "..." : "");

  const start = Math.max(0, idx - 35);
  const end = Math.min(text.length, idx + query.length + 65);
  const prefix = start > 0 ? "..." : "";
  const suffix = end < text.length ? "..." : "";

  const slice = text.slice(start, end);
  const regex = new RegExp(`(${escapeRegExp(query)})`, "gi");
  return prefix + escapeHtml(slice).replace(regex, "<mark>$1</mark>") + suffix;
}

function normalizeManifest(raw) {
  const arr = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return arr
    .map((entry) => {
      if (typeof entry === "string") {
        const stem = entry.replace(/\.json$/i, "");
        return { file: entry, document_id: stem, title: stem, source_pdf: `pdfs/${stem}.pdf` };
      }
      if (entry && typeof entry === "object" && entry.file) {
        const stem = String(entry.file).replace(/\.json$/i, "");
        return {
          file: entry.file,
          document_id: entry.document_id || stem,
          title: entry.title || entry.document_id || stem,
          source_pdf: entry.source_pdf || `pdfs/${stem}.pdf`,
        };
      }
      return null;
    })
    .filter(Boolean);
}

async function loadIndex() {
  try {
    const res = await fetch(`${JSON_BASE_PATH}/manifest.json`);
    if (!res.ok) throw new Error(`manifest.json 로드 실패 (${res.status})`);
    const entries = normalizeManifest(await res.json());
    if (!entries.length) throw new Error("manifest.json에 유효한 문서 항목이 없습니다.");

    const docsData = await Promise.all(
      entries.map(async (meta) => {
        const r = await fetch(`${JSON_BASE_PATH}/${meta.file}`);
        if (!r.ok) throw new Error(`${meta.file} 로드 실패 (${r.status})`);
        return { meta, doc: await r.json() };
      })
    );

    allBlocks = docsData.flatMap(({ meta, doc }) =>
      (doc.blocks || []).map((blk) => ({
        ...blk,
        document_id: doc.document_id || meta.document_id,
        doc_title: doc.title || meta.title,
        source_pdf: doc.source_pdf || meta.source_pdf,
        text: blk.clean_text || blk.text || "",
      }))
    );

    statusText.textContent = `총 ${docsData.length}개 문서, ${allBlocks.length}개 구간 색인 완료`;
  } catch (err) {
    statusText.textContent = `데이터 로드 오류: ${err.message}`;
  }
}

function createResultItem(item, query) {
  const div = document.createElement("div");
  div.className = "result-item";
  div.innerHTML = `
    <div class="result-meta">
      <strong>${escapeHtml(item.doc_title || item.document_id)}</strong> · ${item.page}페이지
    </div>
    <div class="result-snippet">${buildSnippet(item.text, query)}</div>
  `;
  div.addEventListener("click", () => {
    openDetailLayer(item.source_pdf, item.page, query, item.doc_title || item.document_id);
  });
  return div;
}

function updateMoreButton() {
  const oldBtn = document.getElementById("loadMoreBtn");
  if (oldBtn) oldBtn.remove();

  const remaining = currentMatchedResults.length - renderedCount;
  if (remaining <= 0) return;

  const nextBatch = Math.min(MOBILE_PAGE_SIZE, remaining);
  const btn = document.createElement("button");
  btn.id = "loadMoreBtn";
  btn.type = "button";
  btn.className = "more-btn";
  btn.textContent = `더 보기 (+${nextBatch}건, 남은 ${remaining}건)`;
  btn.addEventListener("click", appendNextResults);
  resultsList.appendChild(btn);
}

function appendNextResults() {
  const nextSlice = currentMatchedResults.slice(renderedCount, renderedCount + MOBILE_PAGE_SIZE);
  const fragment = document.createDocumentFragment();
  nextSlice.forEach((item) => fragment.appendChild(createResultItem(item, currentQuery)));

  const oldBtn = document.getElementById("loadMoreBtn");
  if (oldBtn) {
    resultsList.insertBefore(fragment, oldBtn);
  } else {
    resultsList.appendChild(fragment);
  }

  renderedCount += nextSlice.length;
  statusText.textContent =
    currentMatchedResults.length > MOBILE_PAGE_SIZE
      ? `"${currentQuery}" 검색 결과: 총 ${currentMatchedResults.length}건 (${renderedCount}건 표시 중)`
      : `"${currentQuery}" 검색 결과: ${currentMatchedResults.length}건`;

  updateMoreButton();
}

function renderResults(query) {
  const q = query.trim();
  currentQuery = q;
  currentMatchedResults = [];
  renderedCount = 0;
  resultsList.innerHTML = "";

  if (!q) {
    statusText.textContent = `색인된 구간 ${allBlocks.length}개 · 키워드를 입력해 검색하세요.`;
    return;
  }

  const qLower = q.toLowerCase();
  currentMatchedResults = allBlocks.filter((blk) => blk.text.toLowerCase().includes(qLower));

  if (!currentMatchedResults.length) {
    statusText.textContent = `"${q}" 검색 결과: 0건`;
    resultsList.innerHTML = `<p class="result-meta">일치하는 내용이 없습니다.</p>`;
    return;
  }

  appendNextResults();
}

function computeTargetScale(page) {
  if (typeof manualScale === "number") return manualScale;
  const availableWidth = detailBody ? detailBody.clientWidth - 24 : 360;
  const baseViewport = page.getViewport({ scale: 1 });
  return Number(Math.max(0.5, availableWidth / baseViewport.width).toFixed(2));
}

function updateZoomLabel(scale) {
  const pct = Math.round(scale * 100);
  zoomLabel.textContent = manualScale === null ? `맞춤 ${pct}%` : `${pct}%`;
}

async function renderPdfPage({ sourcePdfPath, pageNumber, highlightKeyword, docTitle }) {
  const pdfUrl = `${ROOT_BASE_PATH}/${sourcePdfPath.replace(/^\/+/, "")}`;
  viewerTitle.textContent = `${docTitle}`;
  viewerPageInfo.textContent = `${pageNumber}페이지 로딩 중...`;

  if (currentPdfUrl !== pdfUrl || !currentPdfDoc) {
    currentPdfUrl = pdfUrl;
    currentPdfDoc = await pdfjsLib.getDocument(pdfUrl).promise;
  }

  const page = await currentPdfDoc.getPage(pageNumber);
  const scale = computeTargetScale(page);
  lastRenderedScale = scale;
  updateZoomLabel(scale);

  const viewport = page.getViewport({ scale });
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  textLayerDiv.style.width = `${viewport.width}px`;
  textLayerDiv.style.height = `${viewport.height}px`;
  textLayerDiv.innerHTML = "";

  await page.render({ canvasContext: ctx, viewport }).promise;

  const textContent = await page.getTextContent();
  const kw = (highlightKeyword || "").toLowerCase();

  textContent.items.forEach((item) => {
    if (!("str" in item) || !item.str) return;
    const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
    const fontHeight = Math.hypot(tx[2], tx[3]);
    const span = document.createElement("span");
    span.textContent = item.str;
    span.style.left = `${tx[4]}px`;
    span.style.top = `${tx[5] - fontHeight}px`;
    span.style.fontSize = `${fontHeight}px`;
    if (kw && item.str.toLowerCase().includes(kw)) span.classList.add("hit");
    textLayerDiv.appendChild(span);
  });

  viewerPageInfo.textContent = `${pageNumber} / ${currentPdfDoc.numPages} 페이지 (${sourcePdfPath})`;
}

async function openDetailLayer(sourcePdfPath, pageNumber, highlightKeyword, docTitle) {
  activeViewState = { sourcePdfPath, pageNumber, highlightKeyword, docTitle };
  manualScale = null; // 열 때마다 모바일 폭 맞춤으로 시작
  detailLayer.classList.add("is-open");
  detailLayer.setAttribute("aria-hidden", "false");
  document.body.style.overflow = "hidden";
  detailBody.scrollTo({ top: 0, left: 0 });
  await renderPdfPage(activeViewState);
}

function closeDetailLayer() {
  detailLayer.classList.remove("is-open");
  detailLayer.setAttribute("aria-hidden", "true");
  document.body.style.overflow = "";
}

function applyZoom(nextScale) {
  manualScale = nextScale;
  if (activeViewState) {
    renderPdfPage(activeViewState);
  } else {
    updateZoomLabel(nextScale ?? 1.0);
  }
}

closeDetailBtn.addEventListener("click", closeDetailLayer);
detailLayer.addEventListener("click", (e) => {
  if (e.target === detailLayer) closeDetailLayer();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && detailLayer.classList.contains("is-open")) {
    closeDetailLayer();
  }
});

zoomOutBtn.addEventListener("click", () => {
  const cur = typeof manualScale === "number" ? manualScale : lastRenderedScale;
  applyZoom(Math.max(0.5, Number((cur - 0.2).toFixed(2))));
});
zoomInBtn.addEventListener("click", () => {
  const cur = typeof manualScale === "number" ? manualScale : lastRenderedScale;
  applyZoom(Math.min(3.0, Number((cur + 0.2).toFixed(2))));
});
zoomFitBtn.addEventListener("click", () => applyZoom(null));
zoomResetBtn.addEventListener("click", () => applyZoom(1.5));

searchInput.addEventListener("input", (e) => renderResults(e.target.value));
loadIndex();
