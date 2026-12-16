import * as pdfjsLib from "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs";

pdfjsLib.GlobalWorkerOptions.workerSrc =
  "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs";

const searchInput = document.getElementById("searchInput");
const statusText = document.getElementById("statusText");
const resultsList = document.getElementById("resultsList");
const viewerTitle = document.getElementById("viewerTitle");
const viewerPageInfo = document.getElementById("viewerPageInfo");
const canvas = document.getElementById("pdfCanvas");
const ctx = canvas.getContext("2d");
const textLayerDiv = document.getElementById("textLayer");

let allBlocks = [];
let currentPdfDoc = null;
let currentPdfUrl = "";

// docs/ 폴더에서 서비스될 경우 저장소 루트 기준 상대 경로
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

const PAGE_SIZE = 50;

function renderResults(query, limit = PAGE_SIZE) {
  const q = query.trim();
  resultsList.innerHTML = "";

  if (!q) {
    statusText.textContent = `색인된 구간 ${allBlocks.length}개 · 키워드를 입력해 검색하세요.`;
    return;
  }

  const matched = allBlocks.filter((blk) => blk.text.toLowerCase().includes(q.toLowerCase()));
  statusText.textContent =
    matched.length > limit
      ? `"${q}" 검색 결과: 총 ${matched.length}건 (현재 ${limit}건 표시 중)`
      : `"${q}" 검색 결과: ${matched.length}건`;

  if (matched.length === 0) {
    resultsList.innerHTML = `<p class="result-meta">일치하는 내용이 없습니다.</p>`;
    return;
  }

  matched.slice(0, limit).forEach((item) => {
    const div = document.createElement("div");
    div.className = "result-item";
    div.innerHTML = `
      <div class="result-meta">
        <strong>${escapeHtml(item.doc_title || item.document_id)}</strong> · ${item.page}페이지 · <a href="#page=${item.page}" onclick="event.preventDefault()">해당 영역 보기 →</a>
      </div>
      <div class="result-snippet">${buildSnippet(item.text, q)}</div>
    `;
    div.addEventListener("click", () => {
      openPdfAtPage(item.source_pdf, item.page, q, item.doc_title || item.document_id);
    });
    resultsList.appendChild(div);
  });

  if (matched.length > limit) {
    const moreBtn = document.createElement("button");
    moreBtn.type = "button";
    moreBtn.textContent = `결과 더 보기 (${matched.length - limit}건 남음)`;
    moreBtn.style.cssText =
      "width:100%; padding:10px; margin-top:6px; cursor:pointer; border:1px solid #afb8c1; border-radius:6px; background:#f6f8fa;";
    moreBtn.addEventListener("click", () => {
      renderResults(q, limit + PAGE_SIZE);
    });
    resultsList.appendChild(moreBtn);
  }
}

async function openPdfAtPage(sourcePdfPath, pageNumber, highlightKeyword, docTitle) {
  const pdfUrl = `${ROOT_BASE_PATH}/${sourcePdfPath.replace(/^\/+/, "")}`;
  viewerTitle.textContent = `${docTitle} (${sourcePdfPath})`;
  viewerPageInfo.textContent = `${pageNumber}페이지 로딩 중...`;

  if (currentPdfUrl !== pdfUrl || !currentPdfDoc) {
    currentPdfUrl = pdfUrl;
    currentPdfDoc = await pdfjsLib.getDocument(pdfUrl).promise;
  }

  const page = await currentPdfDoc.getPage(pageNumber);
  const scale = 1.25;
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
  canvas.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

searchInput.addEventListener("input", (e) => renderResults(e.target.value));
loadIndex();
