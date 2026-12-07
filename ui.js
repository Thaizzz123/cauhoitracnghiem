/**
 * ui.js
 * ------------------------------------------------------------------
 * Các hàm thao tác DOM thuần túy: render câu hỏi, hiển thị phản hồi đúng/sai,
 * render lỗi parser, render kết quả cuối, render chip chọn số câu/chế độ.
 * Không chứa logic điều khiển luồng (điều đó nằm ở app.js).
 * ------------------------------------------------------------------
 */

(function (global) {
  'use strict';

  const FEEDBACK_DELAY_MS = 800; // thời gian giữ hiệu ứng đúng/sai trước khi cho phép thao tác tiếp

  /** Escape ký tự HTML để nội dung đề/tên file (vd "p < 0.05") hiển thị đúng nguyên văn. */
  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function renderErrors(errors) {
    const box = document.getElementById('input-errors');
    if (!errors || errors.length === 0) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }
    const items = errors.map(e => {
      const label = e.number ? `Câu ${e.number}` : 'Lỗi chung';
      const sourceTag = e.source ? ` <span class="error-source">[${escapeHtml(e.source)}]</span>` : '';
      const snippet = e.snippet ? ` — "${escapeHtml(e.snippet)}${e.snippet.length >= 100 ? '...' : ''}"` : '';
      return `<li><strong>${label}:</strong>${sourceTag} ${escapeHtml(e.reason)}${snippet}</li>`;
    }).join('');
    box.innerHTML = `<strong>Phát hiện ${errors.length} lỗi:</strong><ul>${items}</ul>`;
    box.hidden = false;
  }

  /**
   * Render danh sách file đã tải lên, giữ đúng thứ tự upload (thứ tự này
   * quyết định thứ tự đánh số câu hỏi). Mỗi mục hiển thị số thứ tự, tên file,
   * trạng thái đọc file, và nút xoá khỏi danh sách.
   * @param {Array<{id, name, status: 'reading'|'ready'|'error', text, errorMsg, questionCount}>} files
   * @param {(id: string) => void} onRemove
   */
  function renderFileList(files, onRemove) {
    const container = document.getElementById('file-list');
    container.innerHTML = '';

    files.forEach((f, idx) => {
      const item = document.createElement('div');
      item.className = 'file-item status-' + f.status;

      const order = document.createElement('div');
      order.className = 'file-item-order';
      order.textContent = '#' + (idx + 1);

      const info = document.createElement('div');
      info.className = 'file-item-info';

      const name = document.createElement('div');
      name.className = 'file-item-name';
      name.textContent = f.name;

      const status = document.createElement('div');
      status.className = 'file-item-status';
      if (f.status === 'reading') {
        status.textContent = 'Đang đọc file...';
      } else if (f.status === 'error') {
        status.textContent = f.errorMsg || 'Lỗi đọc file.';
      } else {
        status.textContent = 'Sẵn sàng';
      }

      info.appendChild(name);
      info.appendChild(status);

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'file-item-remove';
      removeBtn.textContent = '✕';
      removeBtn.title = 'Bỏ file này';
      removeBtn.addEventListener('click', () => onRemove(f.id));

      item.appendChild(order);
      item.appendChild(info);
      item.appendChild(removeBtn);
      container.appendChild(item);
    });
  }

  const MAX_SPLIT_PARTS = 100; // giới hạn số lần chia hiển thị để tránh tạo hàng nghìn ô input cùng lúc

  /** Bật / tắt nút "Bắt đầu" ở màn hình cấu hình (vd khi cấu hình chia lần làm chưa hợp lệ). */
  function setBeginButtonEnabled(enabled) {
    const btn = document.getElementById('btn-begin-quiz');
    if (btn) btn.disabled = !enabled;
  }

  /**
   * Khởi tạo bộ điều khiển "Chia lần làm" gắn với tổng số câu `total`.
   * Dùng gán handler trực tiếp (.onclick / .oninput / .onblur) vì các phần tử
   * khung nằm tĩnh trong DOM và renderCountChips có thể được gọi lại nhiều lần.
   */
  function initSplitConfig(total, onEmit) {
    const maxParts = Math.min(total, MAX_SPLIT_PARTS);
    const decBtn = document.getElementById('btn-split-dec');
    const incBtn = document.getElementById('btn-split-inc');
    const countInput = document.getElementById('split-count-input');
    const evenBtn = document.getElementById('btn-split-even');
    const addBtn = document.getElementById('btn-split-add');
    const listEl = document.getElementById('split-parts-list');
    const summaryEl = document.getElementById('split-summary');
    const noteEl = document.getElementById('split-note');

    if (noteEl) {
      noteEl.textContent = total > MAX_SPLIT_PARTS
        ? `Mỗi lần làm tự động loại trừ các câu đã bốc ở lần trước, không trùng lặp (tối đa ${MAX_SPLIT_PARTS} lần chia).`
        : 'Mỗi lần làm tự động loại trừ các câu đã bốc ở lần trước, không trùng lặp.';
    }

    let active = false;
    let isAutoEven = true;
    let partValues = global.QuizEngine.distributeEvenly(total, 2).map(String);

    countInput.min = '2';
    countInput.max = String(maxParts);
    countInput.value = String(partValues.length);

    function syncValidationAndSummary() {
      const v = global.QuizEngine.validateSplitCounts(partValues, total);

      const inputs = listEl.querySelectorAll('.split-part-input');
      inputs.forEach((inp, idx) => {
        inp.classList.toggle('invalid', v.invalidIndices.includes(idx));
      });

      if (v.errorType === 'invalid_item') {
        summaryEl.className = 'split-summary error';
        summaryEl.textContent = v.sum > total
          ? `Mỗi lần làm cần ít nhất 1 câu (các ô đã nhập đang vượt ${v.sum - total} câu).`
          : `Mỗi lần làm cần ít nhất 1 câu · Đã nhập: ${v.sum} / ${total} câu.`;
      } else if (v.errorType === 'exceeds_total') {
        summaryEl.className = 'split-summary error';
        summaryEl.textContent = `Tổng: ${v.sum} / ${total} câu · Vượt quá ${v.sum - total} câu.`;
      } else if (v.remaining === 0) {
        summaryEl.className = 'split-summary ok';
        summaryEl.textContent = `Tổng: ${v.sum} / ${total} câu · Đã chia hết toàn bộ đề.`;
      } else {
        summaryEl.className = 'split-summary ok';
        summaryEl.textContent = `Tổng: ${v.sum} / ${total} câu · Còn dư ${v.remaining} câu chưa chia.`;
      }

      decBtn.disabled = partValues.length <= 2;
      incBtn.disabled = partValues.length >= maxParts;
      addBtn.disabled = partValues.length >= maxParts;

      if (active && typeof onEmit === 'function') {
        onEmit({
          valid: v.valid,
          counts: v.counts,
          sum: v.sum,
          remaining: v.remaining
        });
      }
    }

    function renderRows(focusLast) {
      listEl.innerHTML = '';
      let lastInput = null;

      partValues.forEach((val, idx) => {
        const row = document.createElement('div');
        row.className = 'split-part-row';

        const label = document.createElement('span');
        label.className = 'split-part-label';
        label.textContent = `Lần ${idx + 1}`;

        const input = document.createElement('input');
        input.type = 'number';
        input.setAttribute('inputmode', 'numeric');
        input.min = '1';
        input.max = String(total);
        input.step = '1';
        input.className = 'split-part-input';
        input.placeholder = 'Số câu';
        input.value = val;
        input.setAttribute('aria-label', `Số câu lần ${idx + 1}`);
        input.addEventListener('input', () => {
          isAutoEven = false;
          partValues[idx] = input.value;
          syncValidationAndSummary();
        });

        const unit = document.createElement('span');
        unit.className = 'split-part-unit';
        unit.textContent = 'câu';

        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'split-part-remove';
        removeBtn.textContent = '✕';
        removeBtn.title = `Xoá lần ${idx + 1}`;
        removeBtn.disabled = partValues.length <= 2;
        removeBtn.addEventListener('click', () => {
          if (partValues.length <= 2) return;
          if (isAutoEven) {
            partValues = global.QuizEngine.distributeEvenly(total, partValues.length - 1).map(String);
          } else {
            partValues.splice(idx, 1);
          }
          countInput.value = String(partValues.length);
          renderRows(false);
        });

        row.appendChild(label);
        row.appendChild(input);
        row.appendChild(unit);
        row.appendChild(removeBtn);
        listEl.appendChild(row);
        lastInput = input;
      });

      syncValidationAndSummary();

      if (focusLast && lastInput) {
        lastInput.focus();
        lastInput.select();
      }
    }

    function resizeParts(targetCount, focusAdded) {
      const clamped = Math.max(2, Math.min(maxParts, targetCount));
      countInput.value = String(clamped);

      if (clamped === partValues.length) {
        syncValidationAndSummary();
        return;
      }

      if (isAutoEven) {
        partValues = global.QuizEngine.distributeEvenly(total, clamped).map(String);
      } else if (clamped < partValues.length) {
        partValues = partValues.slice(0, clamped);
      } else {
        const delta = clamped - partValues.length;
        const currentSum = global.QuizEngine.validateSplitCounts(partValues, total).sum;
        const remaining = Math.max(0, total - currentSum);

        if (delta === 1) {
          partValues.push(remaining > 0 ? String(remaining) : '');
        } else if (remaining >= delta) {
          global.QuizEngine.distributeEvenly(remaining, delta).forEach(n => {
            partValues.push(String(n));
          });
        } else {
          for (let i = 0; i < delta; i++) {
            partValues.push(i < remaining ? '1' : '');
          }
        }
      }

      renderRows(Boolean(focusAdded && !isAutoEven));
    }

    decBtn.onclick = () => resizeParts(partValues.length - 1, false);
    incBtn.onclick = () => resizeParts(partValues.length + 1, false);
    addBtn.onclick = () => resizeParts(partValues.length + 1, true);

    evenBtn.onclick = () => {
      isAutoEven = true;
      partValues = global.QuizEngine.distributeEvenly(total, partValues.length).map(String);
      renderRows(false);
    };

    countInput.oninput = () => {
      const raw = countInput.value.trim();
      if (!/^\d+$/.test(raw)) return;
      const n = parseInt(raw, 10);
      if (n < 2) return; // chờ người dùng gõ tiếp (vd đang gõ "1" để thành "10")
      resizeParts(Math.min(maxParts, n), false);
    };

    countInput.onblur = () => {
      const raw = countInput.value.trim();
      if (/^\d+$/.test(raw)) {
        resizeParts(parseInt(raw, 10), false);
      } else {
        countInput.value = String(partValues.length);
      }
    };

    renderRows(false);

    return {
      setActive(isActive) {
        active = isActive;
        if (active) syncValidationAndSummary();
      }
    };
  }

  /**
   * Render danh sách chip chọn số câu hỏi, dựa trên tổng số câu hợp lệ.
   * Ngoài các chip có sẵn (10 câu / 20 câu / Tất cả), luôn có thêm chip
   * "Tự nhập số câu" và (khi tổng >= 2) chip "Chia lần làm" để tách đề
   * thành nhiều lượt nhỏ không trùng lặp câu.
   */
  function renderCountChips(total, onSelectCount, onSelectSplit) {
    const container = document.getElementById('count-row');
    const customWrap = document.getElementById('count-custom-wrap');
    const customInput = document.getElementById('count-custom-input');
    const customHint = document.getElementById('count-custom-hint');
    const splitWrap = document.getElementById('split-config-wrap');

    container.innerHTML = '';
    customWrap.hidden = true;
    splitWrap.hidden = true;
    customInput.value = '';
    customInput.max = String(total);
    customHint.textContent = `Nhập từ 1 đến ${total}.`;
    customHint.className = 'count-custom-hint';

    let lastSingleCount = total;
    const splitController = total >= 2
      ? initSplitConfig(total, onSelectSplit)
      : null;

    const options = [];
    if (total > 10) options.push({ label: '10 câu', value: 10 });
    if (total > 20) options.push({ label: '20 câu', value: 20 });
    options.push({ label: `Tất cả (${total})`, value: total });

    const allChips = [];

    function activateChip(chip) {
      allChips.forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
    }

    options.forEach((opt, idx) => {
      const chip = document.createElement('div');
      chip.className = 'chip' + (idx === options.length - 1 ? ' active' : '');
      chip.textContent = opt.label;
      chip.dataset.count = opt.value;
      chip.addEventListener('click', () => {
        activateChip(chip);
        customWrap.hidden = true;
        splitWrap.hidden = true;
        if (splitController) splitController.setActive(false);
        lastSingleCount = opt.value;
        onSelectCount(opt.value);
      });
      allChips.push(chip);
      container.appendChild(chip);
    });

    // Chip "Tự nhập số câu" — luôn có, để chọn 1 con số bất kỳ ngoài các mốc
    // có sẵn (vd tổng đề có 446 câu nhưng chỉ muốn luyện 10 câu, 15 câu...).
    const customChip = document.createElement('div');
    customChip.className = 'chip';
    customChip.textContent = 'Tự nhập số câu';
    customChip.addEventListener('click', () => {
      activateChip(customChip);
      customWrap.hidden = false;
      splitWrap.hidden = true;
      if (splitController) splitController.setActive(false);
      const raw = customInput.value.trim();
      const parsed = parseInt(raw, 10);
      if (/^\d+$/.test(raw) && parsed >= 1 && parsed <= total) {
        lastSingleCount = parsed;
      } else if (raw === '') {
        customHint.textContent = `Nhập từ 1 đến ${total} (đang dùng ${lastSingleCount} câu).`;
        customHint.className = 'count-custom-hint';
      }
      onSelectCount(lastSingleCount);
      customInput.focus();
    });
    allChips.push(customChip);
    container.appendChild(customChip);

    // Chip "Chia lần làm" — chỉ hiện khi có từ 2 câu trở lên để tách thành
    // ít nhất 2 đề nhỏ rời nhau (không trùng câu giữa các lần).
    if (splitController) {
      const splitChip = document.createElement('div');
      splitChip.className = 'chip';
      splitChip.id = 'chip-split-mode';
      splitChip.textContent = 'Chia lần làm';
      splitChip.addEventListener('click', () => {
        activateChip(splitChip);
        customWrap.hidden = true;
        splitWrap.hidden = false;
        splitController.setActive(true);
      });
      allChips.push(splitChip);
      container.appendChild(splitChip);
    }

    // Dùng .oninput (gán trực tiếp) thay vì addEventListener, vì hàm này có
    // thể được gọi lại nhiều lần (mỗi lần vào lại màn hình cấu hình) trong
    // khi ô input KHÔNG bị tạo lại — addEventListener sẽ chồng listener cũ,
    // còn gán .oninput luôn thay thế đúng 1 listener duy nhất.
    customInput.oninput = () => {
      const raw = customInput.value.trim();

      if (raw === '') {
        customHint.textContent = `Nhập từ 1 đến ${total} (đang dùng ${lastSingleCount} câu).`;
        customHint.className = 'count-custom-hint';
        return;
      }

      let n = parseInt(raw, 10);
      if (!Number.isFinite(n) || Number.isNaN(n)) {
        customHint.textContent = 'Số câu không hợp lệ.';
        customHint.className = 'count-custom-hint error';
        return;
      }

      if (n < 1) {
        n = 1;
        customInput.value = '1';
      } else if (n > total) {
        n = total;
        customInput.value = String(total);
      }

      customHint.textContent = `Sẽ luyện tập ${n} câu.`;
      customHint.className = 'count-custom-hint';
      lastSingleCount = n;
      onSelectCount(n);
    };

    // Mặc định chọn "Tất cả"
    onSelectCount(total);
  }

  function wireModeChips(onSelectMode) {
    const container = document.getElementById('mode-row');
    container.querySelectorAll('.chip').forEach(chip => {
      chip.addEventListener('click', () => {
        container.querySelectorAll('.chip').forEach(c => c.classList.remove('active'));
        chip.classList.add('active');
        onSelectMode(chip.dataset.mode);
      });
    });
  }

  function renderConfigTotal(total) {
    document.getElementById('config-total-text').textContent = `Tổng cộng: ${total} câu hợp lệ`;
  }

  /** Hiện cảnh báo gọn trên màn hình cấu hình nếu có câu bị bỏ qua do lỗi định dạng. */
  function renderConfigWarning(errorCount) {
    const el = document.getElementById('config-warning-note');
    if (!el) return;
    if (!errorCount || errorCount <= 0) {
      el.hidden = true;
      el.textContent = '';
      return;
    }
    el.hidden = false;
    el.textContent = `Lưu ý: đã bỏ qua ${errorCount} mục lỗi định dạng (bấm "Quay lại" để xem chi tiết).`;
  }

  /** Chỉ render lại danh sách nút đáp án (dùng khi vào câu mới HOẶC xáo lại sau câu sai). */
  function renderOptionsList(question, onSelectOption) {
    const optionsContainer = document.getElementById('quiz-options');
    optionsContainer.innerHTML = '';

    question.options.forEach((text, idx) => {
      const btn = document.createElement('button');
      btn.className = 'option-btn';
      btn.type = 'button';
      btn.textContent = `${String.fromCharCode(65 + idx)}. ${text}`;
      btn.addEventListener('click', () => onSelectOption(idx, btn));
      optionsContainer.appendChild(btn);
    });

    const feedbackEl = document.getElementById('quiz-feedback');
    feedbackEl.hidden = true;
    feedbackEl.className = 'feedback';
  }

  function renderQuestion(question, progress, onSelectOption) {
    const prefix = progress.batchLabel ? `${progress.batchLabel} · ` : '';
    document.getElementById('quiz-progress-text').textContent =
      `${prefix}Câu ${progress.current} / ${progress.total}`;
    document.getElementById('quiz-score-live').textContent = `${progress.correctSoFar} đúng`;
    document.getElementById('progress-bar-fill').style.width =
      `${Math.round(((progress.current - 1) / progress.total) * 100)}%`;

    document.getElementById('quiz-question-text').textContent = question.content;

    renderOptionsList(question, onSelectOption);
  }

  let feedbackTimerId = null;

  function clearAnswerFeedbackTimer() {
    if (feedbackTimerId !== null) {
      clearTimeout(feedbackTimerId);
      feedbackTimerId = null;
    }
  }

  function setOptionsDisabled(disabled) {
    const allButtons = Array.from(document.querySelectorAll('#quiz-options .option-btn'));
    allButtons.forEach(b => (b.disabled = Boolean(disabled)));
  }

  /**
   * Hiển thị hiệu ứng đúng/sai sau khi người dùng chọn 1 đáp án.
   * Chỉ phụ trách hiệu ứng hiển thị; KHÔNG quyết định bước tiếp theo
   * (việc đó do app.js xử lý trong callback onDone).
   */
  function showAnswerFeedback(correct, selectedBtn, onDone) {
    clearAnswerFeedbackTimer();
    setOptionsDisabled(true);

    selectedBtn.classList.add(correct ? 'selected-correct' : 'selected-wrong');

    const feedbackEl = document.getElementById('quiz-feedback');
    feedbackEl.hidden = false;
    feedbackEl.textContent = correct ? 'Chính xác!' : 'Sai rồi, hãy chọn lại.';
    feedbackEl.className = 'feedback ' + (correct ? 'correct' : 'wrong');

    feedbackTimerId = setTimeout(() => {
      feedbackTimerId = null;
      onDone();
    }, FEEDBACK_DELAY_MS);
  }

  // ---------------- Coi lại câu hỏi (review mode) ----------------

  /**
   * Render danh sách đáp án ở chế độ CHỈ XEM (đã trả lời trước đó):
   * - Đáp án đúng luôn tô xanh lá.
   * - Đáp án người dùng đã chọn sai (nếu có) tô đỏ.
   * - Tất cả nút đều bị vô hiệu hoá (không cho bấm).
   */
  function renderReviewOptions(question) {
    const optionsContainer = document.getElementById('quiz-options');
    optionsContainer.innerHTML = '';

    const opts = question.reviewOptions || question.options;
    const correctIdx = question.reviewOptions ? question.reviewCorrectIndex : question.correctIndex;
    const selectedIdx = question.reviewOptions ? question.reviewSelectedIndex : null;

    opts.forEach((text, idx) => {
      const btn = document.createElement('button');
      btn.className = 'option-btn';
      btn.type = 'button';
      btn.disabled = true;
      btn.textContent = `${String.fromCharCode(65 + idx)}. ${text}`;

      if (idx === correctIdx) {
        btn.classList.add('review-correct');
      }
      if (selectedIdx !== null && idx === selectedIdx && selectedIdx !== correctIdx) {
        btn.classList.add('review-wrong');
      }

      optionsContainer.appendChild(btn);
    });

    const feedbackEl = document.getElementById('quiz-feedback');
    feedbackEl.hidden = false;
    const wasCorrect = question.attempted ? question.firstAttemptCorrect : null;
    feedbackEl.className = 'feedback ' + (wasCorrect === false ? 'wrong' : 'correct');
    feedbackEl.textContent = wasCorrect === false
      ? 'Bạn đã chọn sai ở lần trả lời đầu tiên.'
      : 'Bạn đã trả lời đúng.';
  }

  /**
   * Render 1 câu hỏi ở chế độ coi lại (read-only).
   * @param {Object} progress - { current, total, correctSoFar, liveCurrent }
   *   current: số thứ tự câu ĐANG XEM (1-based)
   *   liveCurrent: số thứ tự câu ĐANG LÀM THẬT trong phiên (1-based), dùng để
   *   thanh tiến trình không bị lùi lại khi người dùng chỉ đang coi lại.
   */
  function renderQuestionReview(question, progress) {
    const prefix = progress.batchLabel ? `${progress.batchLabel} · ` : '';
    document.getElementById('quiz-progress-text').textContent =
      `${prefix}Câu ${progress.current} / ${progress.total} · Đang xem lại`;
    document.getElementById('quiz-score-live').textContent = `${progress.correctSoFar} đúng`;
    document.getElementById('progress-bar-fill').style.width =
      `${Math.round(((progress.liveCurrent - 1) / progress.total) * 100)}%`;

    document.getElementById('quiz-question-text').textContent = question.content;
    renderReviewOptions(question);
  }

  /** Ẩn/hiện nút "<-" và banner "đang xem lại", tuỳ theo vị trí đang xem. */
  function updateQuizNav(viewedIndex, liveIndex) {
    const backBtn = document.getElementById('btn-quiz-back');
    backBtn.hidden = viewedIndex <= 0;

    const banner = document.getElementById('quiz-review-banner');
    banner.hidden = viewedIndex === liveIndex;
  }

  /**
   * Render lưới các câu trong menu "coi lại câu hỏi".
   * Câu đã qua (đúng): xanh lá. Câu đã qua (sai lần đầu, cuối cùng vẫn phải
   * trả lời đúng mới qua): đỏ viền + số, vẫn bấm được để xem lại đáp án đã
   * chọn sai. Câu đang làm: viền accent. Câu chưa tới: khoá, không bấm được.
   */
  function renderQuestionListMenu(sessionQuestions, liveIndex, onSelect) {
    const grid = document.getElementById('question-list-grid');
    grid.innerHTML = '';

    sessionQuestions.forEach((q, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'qlist-item';
      btn.textContent = String(idx + 1);

      const reached = idx <= liveIndex;

      if (!reached) {
        btn.classList.add('qlist-locked');
        btn.disabled = true;
      } else if (idx === liveIndex) {
        btn.classList.add('qlist-current');
      } else if (q.attempted) {
        btn.classList.add(q.firstAttemptCorrect ? 'qlist-correct' : 'qlist-wrong');
      }

      if (reached) {
        btn.addEventListener('click', () => onSelect(idx));
      }

      grid.appendChild(btn);
    });
  }

  function openQuestionListModal() {
    document.getElementById('question-list-panel').classList.add('qlist-panel-open');
    document.getElementById('app').classList.add('quiz-list-open');
  }

  function closeQuestionListModal() {
    document.getElementById('question-list-panel').classList.remove('qlist-panel-open');
    document.getElementById('app').classList.remove('quiz-list-open');
  }

  /** Đang mở khung danh sách câu hỏi hay không (dùng cho logic "bấm ra ngoài để đóng"). */
  function isQuestionListModalOpen() {
    return document.getElementById('question-list-panel').classList.contains('qlist-panel-open');
  }

  function renderResult(final, splitContext) {
    document.getElementById('result-score').textContent = final.score;
    document.getElementById('result-detail').textContent =
      `Đúng ${final.correct} / ${final.total} câu`;

    const hasWrong = final.wrongOriginalQuestions.length > 0;
    const retryWrongBtn = document.getElementById('btn-retry-wrong');
    retryWrongBtn.hidden = !hasWrong;

    const badgeEl = document.getElementById('result-batch-badge');
    const noteEl = document.getElementById('result-batch-note');
    const nextBtn = document.getElementById('btn-next-batch');

    if (!splitContext) {
      badgeEl.hidden = true;
      badgeEl.textContent = '';
      noteEl.hidden = true;
      noteEl.textContent = '';
      nextBtn.hidden = true;
      return;
    }

    badgeEl.hidden = false;
    badgeEl.textContent = splitContext.isRetryWrong
      ? `Đề ${splitContext.partNumber} / ${splitContext.totalParts} · Ôn câu sai`
      : `Đề ${splitContext.partNumber} / ${splitContext.totalParts}`;

    if (splitContext.nextPartNumber !== null) {
      const remainingBatches = splitContext.totalParts - splitContext.partNumber;
      noteEl.hidden = false;
      noteEl.textContent =
        `Còn ${remainingBatches} đề tiếp theo (${splitContext.remainingPlannedCount} câu chưa làm, không trùng lặp).`;

      nextBtn.hidden = false;
      nextBtn.textContent =
        `Làm tiếp đề ${splitContext.nextPartNumber} (${splitContext.nextPartCount} câu)`;
      // Khi còn câu sai: "Làm lại các câu đã sai" giữ vai trò nút chính,
      // nút "Làm tiếp đề ..." nằm ngay bên dưới với viền nhấn nhẹ.
      // Khi đã đúng hết (hoặc làm xong câu sai): "Làm tiếp đề ..." nổi bật nhất.
      nextBtn.className = hasWrong
        ? 'btn btn-secondary btn-next-accent'
        : 'btn btn-primary';
    } else {
      nextBtn.hidden = true;
      noteEl.hidden = false;
      if (splitContext.plannedTotal === splitContext.bankTotal) {
        noteEl.textContent =
          `Đã hoàn thành toàn bộ ${splitContext.totalParts} / ${splitContext.totalParts} đề (${splitContext.plannedTotal} câu).`;
      } else {
        noteEl.textContent =
          `Đã hoàn thành ${splitContext.totalParts} / ${splitContext.totalParts} đề đã chia (${splitContext.plannedTotal} / ${splitContext.bankTotal} câu).`;
      }
    }
  }

  const api = {
    renderErrors,
    renderFileList,
    renderCountChips,
    setBeginButtonEnabled,
    wireModeChips,
    renderConfigTotal,
    renderConfigWarning,
    renderQuestion,
    renderOptionsList,
    showAnswerFeedback,
    clearAnswerFeedbackTimer,
    setOptionsDisabled,
    renderResult,
    renderQuestionReview,
    updateQuizNav,
    renderQuestionListMenu,
    openQuestionListModal,
    closeQuestionListModal,
    isQuestionListModalOpen
  };
  global.QuizUI = api;
})(typeof window !== 'undefined' ? window : globalThis);
