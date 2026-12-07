/**
 * app.js
 * ------------------------------------------------------------------
 * Điều phối chính của ứng dụng: quản lý chuyển màn hình và kết nối
 * parser.js -> quiz-engine.js -> ui.js. Không chứa logic parse/shuffle/
 * chấm điểm (đã tách riêng ở các module tương ứng).
 * ------------------------------------------------------------------
 */

(function () {
  'use strict';

  const engine = window.QuizEngine.createEngine();
  let lastFinalResult = null;   // kết quả lượt vừa xong, phục vụ nút "Làm lại các câu đã sai"
  let currentBank = [];         // câu hỏi hợp lệ vừa parse được, chờ cấu hình để bắt đầu
  let selectedCount = null;     // số câu được chọn ở màn hình cấu hình (null = tất cả)
  let selectedMode = 'shuffle'; // 'shuffle' | 'order'
  let isSplitMode = false;      // đang chọn chip "Chia lần làm" ở màn hình cấu hình hay không
  let splitSelection = { valid: false, counts: [] }; // cấu hình chia lần làm đang chọn

  // Kế hoạch chia đề đang chạy (null nếu làm 1 lượt bình thường):
  // { batches: Array<Array>, currentIndex: number, plannedTotal: number, bankTotal: number, mode: string }
  // Được giữ nguyên qua các lượt "Làm lại các câu đã sai" để xong vẫn bấm "Làm tiếp đề ..." được.
  let splitPlan = null;
  let isRetryWrongSession = false;
  let lastParseErrorCount = 0;
  let isAwaitingFeedback = false;
  let sessionToken = 0;

  function cancelPendingFeedback() {
    window.QuizUI.clearAnswerFeedbackTimer();
    isAwaitingFeedback = false;
    sessionToken++;
  }

  // Chỉ số (0-based) của câu ĐANG ĐƯỢC XEM trên màn hình, có thể khác với
  // câu đang làm thật (engine.getCurrentIndex()) khi người dùng bấm "<-" hoặc
  // chọn 1 câu cũ trong menu để coi lại. viewedIndex === engine.getCurrentIndex()
  // nghĩa là đang ở câu sống (live), cho phép bấm chọn đáp án bình thường.
  let viewedIndex = 0;

  // Danh sách file đã tải lên, giữ đúng thứ tự upload (dữ liệu chỉ tồn tại
  // tạm thời trong bộ nhớ của tab hiện tại — reset trang là mất, đúng như
  // toàn bộ dữ liệu khác của app này).
  // Mỗi phần tử: { id, name, status: 'reading'|'ready'|'error', text, errorMsg }
  let uploadedFiles = [];
  let fileIdCounter = 0;

  function showScreen(screenId) {
    document.querySelectorAll('.screen').forEach(el => el.classList.remove('active'));
    document.getElementById(screenId).classList.add('active');
    if (typeof window.scrollTo === 'function') {
      window.scrollTo(0, 0);
    }
  }

  /**
   * Hiển thị câu tại vị trí `index` trong phiên hiện tại.
   *  - Nếu index chính là câu đang làm thật (live) -> render bình thường,
   *    cho phép chọn đáp án.
   *  - Nếu index là 1 câu ĐÃ QUA (< câu live) -> render ở chế độ CHỈ XEM
   *    (coi lại), tô xanh đáp án đúng / đỏ đáp án đã chọn sai, không cho bấm.
   */
  function getCurrentBatchLabel() {
    if (!splitPlan) return '';
    const partNo = splitPlan.currentIndex + 1;
    const totalParts = splitPlan.batches.length;
    return isRetryWrongSession
      ? `Đề ${partNo}/${totalParts} (câu sai)`
      : `Đề ${partNo}/${totalParts}`;
  }

  function getSplitResultContext() {
    if (!splitPlan) return null;
    const totalParts = splitPlan.batches.length;
    const nextIdx = splitPlan.currentIndex + 1;
    const hasNext = nextIdx < totalParts;
    let remainingPlannedCount = 0;
    for (let i = nextIdx; i < totalParts; i++) {
      remainingPlannedCount += splitPlan.batches[i].length;
    }
    return {
      partNumber: splitPlan.currentIndex + 1,
      totalParts,
      isRetryWrong: isRetryWrongSession,
      nextPartNumber: hasNext ? nextIdx + 1 : null,
      nextPartCount: hasNext ? splitPlan.batches[nextIdx].length : 0,
      remainingPlannedCount,
      plannedTotal: splitPlan.plannedTotal,
      bankTotal: splitPlan.bankTotal
    };
  }

  function showQuestionAtIndex(index) {
    const total = engine.getSessionLength();
    if (total === 0) return;

    const liveIndex = engine.getCurrentIndex();
    const clamped = Math.max(0, Math.min(index, liveIndex));
    viewedIndex = clamped;

    const question = engine.getQuestionAt(viewedIndex);
    if (!question) return;

    const progress = engine.getProgress();
    const displayProgress = {
      current: viewedIndex + 1,
      total,
      correctSoFar: progress.correctSoFar,
      liveCurrent: liveIndex + 1,
      batchLabel: getCurrentBatchLabel()
    };

    if (viewedIndex === liveIndex) {
      window.QuizUI.renderQuestion(question, displayProgress, handleSelectOption);
      // Nếu đang trong 800ms chờ hiệu ứng đúng/sai của câu vừa bấm rồi người dùng
      // xem lại câu cũ và quay về live sớm, giữ khóa nút đáp án để tránh nộp đúp.
      if (isAwaitingFeedback) {
        window.QuizUI.setOptionsDisabled(true);
      }
    } else {
      window.QuizUI.renderQuestionReview(question, displayProgress);
    }

    window.QuizUI.updateQuizNav(viewedIndex, liveIndex);
  }

  function renderCurrentQuestion() {
    if (!engine.getCurrentQuestion()) {
      finishSession();
      return;
    }
    showQuestionAtIndex(engine.getCurrentIndex());
  }

  function handleSelectOption(selectedIdx, selectedBtn) {
    // Chỉ cho phép trả lời khi đang thực sự ở câu live và KHÔNG trong thời gian
    // chờ hiệu ứng đúng/sai của lần bấm trước.
    if (isAwaitingFeedback || viewedIndex !== engine.getCurrentIndex()) return;

    const activeToken = sessionToken;
    const answeredIndex = engine.getCurrentIndex();
    const result = engine.submitAnswer(selectedIdx);
    if (!result) return;

    isAwaitingFeedback = true;

    window.QuizUI.showAnswerFeedback(result.correct, selectedBtn, () => {
      if (activeToken !== sessionToken) return;
      isAwaitingFeedback = false;

      if (result.correct) {
        if (result.sessionFinished) {
          finishSession();
        } else if (viewedIndex === answeredIndex || viewedIndex === engine.getCurrentIndex()) {
          showQuestionAtIndex(engine.getCurrentIndex());
        } else {
          // Người dùng đang chủ động xem lại 1 câu cũ trong lúc chờ 800ms:
          // không kéo giật họ ra khỏi câu đang xem, chỉ cập nhật thanh tiến trình & nút điều hướng.
          showQuestionAtIndex(viewedIndex);
        }
      } else {
        // Sai: xáo lại vị trí A/B/C/D của CHÍNH câu này rồi cho chọn lại,
        // để tránh việc chỉ nhớ vị trí thay vì nhớ nội dung đáp án đúng.
        const reshuffled = engine.reshuffleCurrentQuestion();
        // Nếu trong lúc chờ hiệu ứng, người dùng đã bấm "←" / chọn câu cũ để
        // xem lại thì KHÔNG vẽ đè bảng đáp án của câu live lên màn hình xem
        // lại. Khi họ quay về câu live, câu này sẽ tự render theo thứ tự đã xáo.
        if (viewedIndex === engine.getCurrentIndex()) {
          window.QuizUI.renderOptionsList(reshuffled, handleSelectOption);
        }
      }
    });
  }

  function finishSession() {
    cancelPendingFeedback();
    lastFinalResult = engine.getFinalResult();
    window.QuizUI.renderResult(lastFinalResult, getSplitResultContext());
    window.QuizUI.closeQuestionListModal();
    showScreen('screen-result');
  }

  function goToConfigScreen() {
    // Nếu còn file nào chưa đọc xong (đang 'reading'), chặn lại và báo cho
    // người dùng đợi thay vì âm thầm bỏ qua nội dung file đó.
    const stillReading = uploadedFiles.some(f => f.status === 'reading');
    if (stillReading) {
      window.QuizUI.renderErrors([{
        number: null,
        source: '',
        snippet: '',
        reason: 'Còn file đang đọc dở, đợi vài giây rồi bấm "Tiếp tục" lại nhé.'
      }]);
      return;
    }

    // Nguồn 1: nội dung gõ tay trong textarea (nếu có) — luôn được tính
    // TRƯỚC tất cả file, vì đây là nội dung đã có sẵn trong ô nhập.
    // Nguồn 2..N: từng file, theo đúng thứ tự đã tải lên (uploadedFiles đã
    // luôn được append vào cuối mảng theo thời điểm chọn/đọc).
    const sources = [
      { label: 'Nội dung nhập tay', text: document.getElementById('input-textarea').value }
    ];
    uploadedFiles
      .filter(f => f.status === 'ready')
      .forEach(f => sources.push({ label: f.name, text: f.text }));

    let parsedResult;
    try {
      if (!window.QuizParser) {
        throw new Error('Chưa tải được bộ phân tích đề (parser.js). Hãy tải lại trang rồi thử lại.');
      }
      parsedResult = window.QuizParser.parseMultipleQuizTexts(sources);
    } catch (err) {
      // Trước đây nếu bước này lỗi (vd trình duyệt điện thoại quá cũ) thì nút
      // "Tiếp tục" im lặng không làm gì. Giờ luôn hiện lý do ra màn hình.
      window.QuizUI.renderErrors([{
        number: null,
        source: '',
        snippet: '',
        reason: 'Không xử lý được đề: ' + ((err && err.message) || 'lỗi không xác định') + '.'
      }]);
      return;
    }
    const { questions, errors } = parsedResult;

    const hasAnyNonEmptySource = sources.some(s => (s.text || '').trim().length > 0);
    if (!hasAnyNonEmptySource) {
      const hasFileErrors = uploadedFiles.some(f => f.status === 'error');
      window.QuizUI.renderErrors([{
        number: null,
        source: '',
        snippet: '',
        reason: hasFileErrors
          ? 'Tất cả file tải lên đều bị lỗi đọc. Hãy kiểm tra lại định dạng (.txt / .docx) hoặc dán đề trực tiếp.'
          : 'Vui lòng dán nội dung đề hoặc tải file (.txt / .docx) lên trước khi tiếp tục.'
      }]);
      return;
    }

    if (questions.length === 0 && errors.length === 0) {
      window.QuizUI.renderErrors([{
        number: null,
        source: '',
        snippet: '',
        reason: 'Không tìm thấy câu hỏi hợp lệ nào. Đảm bảo mỗi câu có nhãn "Câu ...", đủ 4 đáp án A/B/C/D và dấu "*" trước đáp án đúng.'
      }]);
      return;
    }

    window.QuizUI.renderErrors(errors);

    if (questions.length === 0) {
      // Không có câu nào hợp lệ -> không cho đi tiếp.
      return;
    }

    currentBank = questions;
    lastParseErrorCount = errors.length;
    engine.setBank(questions);
    openConfigScreen(true);
  }

  function openConfigScreen(resetMode) {
    cancelPendingFeedback();
    splitPlan = null;
    isRetryWrongSession = false;
    isSplitMode = false;
    splitSelection = { valid: false, counts: [] };

    window.QuizUI.renderConfigTotal(currentBank.length);
    window.QuizUI.renderConfigWarning(lastParseErrorCount);
    window.QuizUI.renderCountChips(
      currentBank.length,
      count => {
        isSplitMode = false;
        selectedCount = count;
        window.QuizUI.setBeginButtonEnabled(true);
      },
      splitState => {
        isSplitMode = true;
        splitSelection = splitState;
        window.QuizUI.setBeginButtonEnabled(Boolean(splitState && splitState.valid));
      }
    );

    if (resetMode) {
      selectedMode = 'shuffle';
      resetModeChipToShuffle();
    }

    showScreen('screen-config');
  }

  /**
   * Đồng bộ lại chip "Chế độ" về "Ngẫu nhiên" (khớp với việc selectedMode bị
   * reset về 'shuffle' mỗi lần vào lại màn cấu hình từ đầu). Nếu không làm
   * bước này, chip DOM (tĩnh, không tự re-render) có thể vẫn đang hiển thị
   * lựa chọn "Theo thứ tự" từ lượt trước đó, gây lệch giữa những gì người
   * dùng THẤY và mode THẬT SỰ sẽ chạy khi bấm "Bắt đầu".
   */
  function resetModeChipToShuffle() {
    const modeRow = document.getElementById('mode-row');
    modeRow.querySelectorAll('.chip').forEach(c => c.classList.remove('active'));
    const shuffleChip = modeRow.querySelector('.chip[data-mode="shuffle"]');
    if (shuffleChip) shuffleChip.classList.add('active');
  }

  function startSplitBatch(batchIndex) {
    if (!splitPlan || batchIndex < 0 || batchIndex >= splitPlan.batches.length) return;
    cancelPendingFeedback();
    splitPlan.currentIndex = batchIndex;
    isRetryWrongSession = false;
    // Thứ tự câu trong từng đề nhỏ đã được quyết định sẵn ở buildSplitBatches
    // (đảo Fisher–Yates toàn đề khi 'shuffle' hoặc giữ nguyên khi 'order').
    // Truyền mode: 'order' để giữ nguyên lát cắt đó; đáp án A/B/C/D vẫn luôn được đảo.
    engine.startSession(splitPlan.batches[batchIndex], { mode: 'order', count: null });
    viewedIndex = 0;
    showScreen('screen-quiz');
    renderCurrentQuestion();
  }

  function beginQuizFromConfig() {
    if (isSplitMode) {
      if (!splitSelection || !splitSelection.valid) return;
      const batches = window.QuizEngine.buildSplitBatches(
        currentBank,
        splitSelection.counts,
        selectedMode
      );
      const plannedTotal = splitSelection.counts.reduce((acc, n) => acc + n, 0);
      splitPlan = {
        batches,
        currentIndex: 0,
        plannedTotal,
        bankTotal: currentBank.length,
        mode: selectedMode
      };
      startSplitBatch(0);
      return;
    }

    cancelPendingFeedback();
    splitPlan = null;
    isRetryWrongSession = false;
    engine.startSession(currentBank, { mode: selectedMode, count: selectedCount });
    viewedIndex = 0;
    showScreen('screen-quiz');
    renderCurrentQuestion();
  }

  // ---------------- Upload file ----------------

  function reRenderFileList() {
    window.QuizUI.renderFileList(uploadedFiles, handleRemoveFile);
  }

  function handleRemoveFile(id) {
    uploadedFiles = uploadedFiles.filter(f => f.id !== id);
    reRenderFileList();
  }

  function isDocxFile(file) {
    const nameLower = (file.name || '').toLowerCase();
    return nameLower.endsWith('.docx') ||
      file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }

  function readFileAsArrayBuffer(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Không đọc được nội dung file.'));
      reader.readAsArrayBuffer(file);
    });
  }

  function readFileAsPlainText(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Không đọc được nội dung file.'));
      reader.readAsText(file, 'UTF-8');
    });
  }

  /**
   * Đọc nội dung 1 file thành văn bản thuần để đưa vào parser:
   *  - File .docx: giải nén bằng mammoth.js (đọc trực tiếp arrayBuffer, không
   *    cần convert tay sang .txt trước). File .docx thực chất là 1 file zip,
   *    nếu đọc thẳng như text thuần sẽ ra toàn ký tự rác (mở đầu bằng "PK"),
   *    nên bắt buộc phải qua bước giải nén này.
   *  - File .txt (hoặc bất kỳ file text nào khác): đọc thẳng như trước.
   */
  function readFileContent(file) {
    if (isDocxFile(file)) {
      if (typeof window.mammoth === 'undefined') {
        return Promise.reject(new Error(
          'Chưa tải được thư viện đọc file .docx (có thể do mất mạng). Thử lại hoặc dùng file .txt.'
        ));
      }
      return readFileAsArrayBuffer(file).then(arrayBuffer =>
        window.mammoth.extractRawText({ arrayBuffer })
          .then(result => result.value)
          .catch(() => {
            throw new Error('File .docx bị lỗi hoặc không đúng định dạng Word, không đọc được nội dung.');
          })
      );
    }
    return readFileAsPlainText(file);
  }

  function handleFilesSelected(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    files.forEach(file => {
      const entry = {
        id: 'f' + (++fileIdCounter),
        name: file.name,
        status: 'reading',
        text: '',
        errorMsg: ''
      };
      // Thêm vào CUỐI danh sách hiện có -> giữ đúng nguyên tắc "up trước tính
      // trước": file/lượt chọn nào thêm vào trước sẽ đứng trước trong mảng,
      // và do đó được đánh số câu hỏi trước khi gộp nguồn ở goToConfigScreen.
      uploadedFiles.push(entry);

      readFileContent(file)
        .then(text => {
          entry.status = 'ready';
          entry.text = text;
        })
        .catch(err => {
          entry.status = 'error';
          entry.errorMsg = err.message || 'Không đọc được file.';
        })
        .finally(() => {
          reRenderFileList();
        });
    });

    reRenderFileList();
  }

  function resetFileUploads() {
    uploadedFiles = [];
    reRenderFileList();
  }



  // ---------------- Đổi giao diện sáng / tối ----------------
  const THEME_STORAGE_KEY = 'quiz-theme-preference';

  document.getElementById('btn-theme-toggle').addEventListener('click', () => {
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const next = isLight ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', next);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch (e) {
      // localStorage bị chặn (vd chế độ ẩn danh) -> đổi giao diện vẫn hoạt
      // động bình thường cho phiên hiện tại, chỉ là không lưu lại được.
    }
  });

  document.getElementById('btn-go-input').addEventListener('click', () => {
    showScreen('screen-input');
  });

  document.getElementById('btn-back-home').addEventListener('click', () => {
    showScreen('screen-home');
  });

  document.getElementById('btn-go-config').addEventListener('click', goToConfigScreen);

  document.getElementById('input-file').addEventListener('change', (e) => {
    handleFilesSelected(e.target.files);
    // Reset value để cho phép chọn lại đúng những file đó ở lượt sau
    // (browser không bắn change event nếu chọn lại y hệt FileList cũ).
    e.target.value = '';
  });

  document.getElementById('btn-back-input').addEventListener('click', () => {
    showScreen('screen-input');
  });

  document.getElementById('btn-begin-quiz').addEventListener('click', beginQuizFromConfig);

  window.QuizUI.wireModeChips(mode => {
    selectedMode = mode;
  });

  document.getElementById('btn-retry-wrong').addEventListener('click', () => {
    if (!lastFinalResult || lastFinalResult.wrongOriginalQuestions.length === 0) return;
    cancelPendingFeedback();
    // Giữ nguyên splitPlan (nếu đang chia lần làm) để sau khi ôn xong các câu
    // sai của đề hiện tại, người dùng vẫn bấm "Làm tiếp đề ..." được.
    isRetryWrongSession = true;
    // Luôn xáo cả thứ tự câu lẫn đáp án cho lượt luyện lại câu sai.
    engine.startSession(lastFinalResult.wrongOriginalQuestions, { mode: 'shuffle', count: null });
    viewedIndex = 0;
    showScreen('screen-quiz');
    renderCurrentQuestion();
  });

  document.getElementById('btn-next-batch').addEventListener('click', () => {
    if (!splitPlan) return;
    const nextIdx = splitPlan.currentIndex + 1;
    if (nextIdx >= splitPlan.batches.length) return;
    startSplitBatch(nextIdx);
  });

  document.getElementById('btn-retry-all').addEventListener('click', () => {
    openConfigScreen(false);
  });

  document.getElementById('btn-new-quiz').addEventListener('click', () => {
    cancelPendingFeedback();
    splitPlan = null;
    isRetryWrongSession = false;
    lastParseErrorCount = 0;
    document.getElementById('input-textarea').value = '';
    resetFileUploads();
    window.QuizUI.renderErrors([]);
    showScreen('screen-input');
  });

  // ---------------- Coi lại câu hỏi (review mode) ----------------

  // Nút "<-" góc dưới trái: lùi lại xem câu ngay trước câu đang xem.
  document.getElementById('btn-quiz-back').addEventListener('click', () => {
    showQuestionAtIndex(viewedIndex - 1);
  });

  // Nút "☰" góc dưới phải: mở menu liệt kê toàn bộ câu trong phiên.
  document.getElementById('btn-quiz-list').addEventListener('click', () => {
    window.QuizUI.renderQuestionListMenu(
      sessionSnapshot(),
      engine.getCurrentIndex(),
      (idx) => {
        window.QuizUI.closeQuestionListModal();
        showQuestionAtIndex(idx);
      }
    );
    window.QuizUI.openQuestionListModal();
  });

  document.getElementById('btn-close-question-list').addEventListener('click', () => {
    window.QuizUI.closeQuestionListModal();
  });

  // Bấm ra ngoài khung danh sách câu hỏi (và ngoài nút "☰" mở nó) thì tự đóng lại.
  document.addEventListener('click', (e) => {
    if (!window.QuizUI.isQuestionListModalOpen()) return;
    const panel = document.getElementById('question-list-panel');
    const toggleBtn = document.getElementById('btn-quiz-list');
    if (panel.contains(e.target) || toggleBtn.contains(e.target)) return;
    window.QuizUI.closeQuestionListModal();
  });

  // Banner "Đang xem lại" -> quay về đúng câu đang làm thật.
  document.getElementById('btn-review-back-live').addEventListener('click', () => {
    showQuestionAtIndex(engine.getCurrentIndex());
  });

  /** Lấy toàn bộ câu trong phiên hiện tại (0..total-1) để hiển thị menu. */
  function sessionSnapshot() {
    const total = engine.getSessionLength();
    const arr = [];
    for (let i = 0; i < total; i++) {
      arr.push(engine.getQuestionAt(i));
    }
    return arr;
  }

})();
