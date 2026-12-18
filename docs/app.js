import * as pdfjsLib from "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs";

pdfjsLib.GlobalWorkerOptions.workerSrc =
  "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs";

const searchInput = document.getElementById("searchInput");
const statusText = document.getElementById("statusText");
const resultsList = document.getElementById("resultsList");
const viewerPanel = document.getElementById("viewerPanel");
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
let currentPdfDoc = null;
let currentPdfUrl = "";
let activeViewState = null; // { sourcePdfPath, pageNumber, highlightKeyword, docTitle }

// 검색 결과 페이지네이션 상태
const RESULTS_PAGE_SIZE = 50;
let currentQuery = "";
let currentMatchedResults = [];
let renderedCount = 0;

// null이면 패널 폭에 맞춘 자동 스케일, 숫자면 고정 배율(예: 1.5 = 150%)
let manualScale = null;
let lastRenderedScale = 1.5;

const JSON_BASE_PATH = "../data/json";
const ROOT_BASE_PATH = "..";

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
  if (idx === -1) return escapeHtml(text.slice(0, 160)) + (text.length > 160 ? "..." : "");

  const start = Math.max(0, idx - 60);
  const end = Math.min(text.length, idx + query.length + 90);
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
        return {
          file: entry,
          document_id: stem,
          title: stem,
          source_pdf: `pdfs/${stem}.pdf`,
        };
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
    const manifestUrl = `${JSON_BASE_PATH}/manifest.json`;
    const res = await fetch(manifestUrl);
    if (!res.ok) {
      throw new Error(`manifest.json 로드 실패 (${res.status} ${res.statusText})`);
    }

    const rawManifest = await res.json();
    const entries = normalizeManifest(rawManifest);
    if (entries.length === 0) {
      throw new Error("manifest.json에 유효한 문서 항목이 없습니다.");
    }

    const docsData = await Promise.all(
      entries.map(async (meta) => {
        const docUrl = `${JSON_BASE_PATH}/${meta.file}`;
        const r = await fetch(docUrl);
        if (!r.ok) {
          throw new Error(`${meta.file} 로드 실패 (${r.status})`);
        }
        const doc = await r.json();
        return { meta, doc };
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

function createResultItemElement(item, query) {
  const div = document.createElement("div");
  div.className = "result-item";
  div.innerHTML = `
    <div class="result-meta">
      <strong>${escapeHtml(item.doc_title || item.document_id)}</strong> · ${item.page}페이지 · <a href="#page=${item.page}" onclick="event.preventDefault()">해당 영역 보기 →</a>
    </div>
    <div class="result-snippet">${buildSnippet(item.text, query)}</div>
  `;
  div.addEventListener("click", () => {
    openPdfAtPage(item.source_pdf, item.page, query, item.doc_title || item.document_id, true);
  });
  return div;
}

function updateLoadMoreButton() {
  const existingBtn = document.getElementById("loadMoreBtn");
  if (existingBtn) existingBtn.remove();

  const remaining = currentMatchedResults.length - renderedCount;
  if (remaining <= 0) return;

  const nextBatch = Math.min(RESULTS_PAGE_SIZE, remaining);
  const btn = document.createElement("button");
  btn.id = "loadMoreBtn";
  btn.type = "button";
  btn.textContent = `더 보기 (+${nextBatch}건, 남은 ${remaining}건)`;
  btn.style.cssText = [
    "width: 100%",
    "padding: 10px 12px",
    "margin-top: 8px",
    "font-size: 14px",
    "border: 1px solid #afb8c1",
    "border-radius: 6px",
    "background: #f6f8fa",
    "color: #1f2328",
    "cursor: pointer",
  ].join("; ");

  btn.addEventListener("click", () => {
    appendNextResults();
  });

  resultsList.appendChild(btn);
}

function appendNextResults() {
  const nextSlice = currentMatchedResults.slice(
    renderedCount,
    renderedCount + RESULTS_PAGE_SIZE
  );

  const fragment = document.createDocumentFragment();
  nextSlice.forEach((item) => {
    fragment.appendChild(createResultItemElement(item, currentQuery));
  });

  const existingBtn = document.getElementById("loadMoreBtn");
  if (existingBtn) {
    resultsList.insertBefore(fragment, existingBtn);
  } else {
    resultsList.appendChild(fragment);
  }

  renderedCount += nextSlice.length;
  statusText.textContent =
    currentMatchedResults.length > RESULTS_PAGE_SIZE
      ? `"${currentQuery}" 검색 결과: 총 ${currentMatchedResults.length}건 (${renderedCount}건 표시 중)`
      : `"${currentQuery}" 검색 결과: ${currentMatchedResults.length}건`;

  updateLoadMoreButton();
}

function renderResults(query) {
  const q = query.trim();
  currentQuery = q;
  resultsList.innerHTML = "";
  renderedCount = 0;
  currentMatchedResults = [];

  if (!q) {
    statusText.textContent = `색인된 구간 ${allBlocks.length}개 · 키워드를 입력해 검색하세요.`;
    return;
  }

  const qLower = q.toLowerCase();
  currentMatchedResults = allBlocks.filter((blk) =>
    blk.text.toLowerCase().includes(qLower)
  );

  if (currentMatchedResults.length === 0) {
    statusText.textContent = `"${q}" 검색 결과: 0건`;
    resultsList.innerHTML = `<p class="result-meta">일치하는 내용이 없습니다.</p>`;
    return;
  }

  appendNextResults();
}

function computeTargetScale(page) {
  if (typeof manualScale === "number") {
    return manualScale;
  }
  const availableWidth = viewerPanel ? viewerPanel.clientWidth - 48 : 800;
  const baseViewport = page.getViewport({ scale: 1 });
  const fitWidthScale = Math.max(0.8, availableWidth / baseViewport.width);
  return Number(fitWidthScale.toFixed(2));
}

function updateZoomLabel(scale) {
  const pct = Math.round(scale * 100);
  zoomLabel.textContent = manualScale === null ? `맞춤 ${pct}%` : `${pct}%`;
}

async function openPdfAtPage(sourcePdfPath, pageNumber, highlightKeyword, docTitle, shouldScroll = false) {
  activeViewState = { sourcePdfPath, pageNumber, highlightKeyword, docTitle };

  const pdfUrl = `${ROOT_BASE_PATH}/${sourcePdfPath.replace(/^\/+/, "")}`;
  viewerTitle.textContent = `${docTitle} (${sourcePdfPath})`;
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
    if (kw && item.str.toLowerCase().includes(kw)) {
      span.classList.add("hit");
    }
    textLayerDiv.appendChild(span);
  });

  viewerPageInfo.textContent = `${pageNumber} / ${currentPdfDoc.numPages} 페이지`;
  if (shouldScroll) {
    viewerPanel.scrollTo({ top: 0, behavior: "smooth" });
  }
}

function applyZoom(nextScale) {
  manualScale = nextScale;
  if (activeViewState) {
    openPdfAtPage(
      activeViewState.sourcePdfPath,
      activeViewState.pageNumber,
      activeViewState.highlightKeyword,
      activeViewState.docTitle,
      false
    );
  } else {
    updateZoomLabel(nextScale ?? 1.5);
  }
}

zoomOutBtn.addEventListener("click", () => {
  const current = typeof manualScale === "number" ? manualScale : lastRenderedScale;
  applyZoom(Math.max(0.75, Number((current - 0.2).toFixed(2))));
});

zoomInBtn.addEventListener("click", () => {
  const current = typeof manualScale === "number" ? manualScale : lastRenderedScale;
  applyZoom(Math.min(3.0, Number((current + 0.2).toFixed(2))));
});

zoomFitBtn.addEventListener("click", () => {
  applyZoom(null);
});

zoomResetBtn.addEventListener("click", () => {
  applyZoom(1.5);
});

searchInput.addEventListener("input", (e) => renderResults(e.target.value));
loadIndex();
