;;; malebolge-ert.el --- ERT suite for the Emacs attach client -*- lexical-binding: t; -*-

;;; Commentary:

;; Headless, daemon-free tests for `emacs/malebolge.el'.  Run with:
;;
;;   emacs --batch -Q -L emacs -l ert -l test/malebolge-ert.el \
;;         -f ert-run-tests-batch-and-exit
;;
;; or `just ert'.
;;
;; ASSUMED API (PHASE-03; the implementation must provide these names):
;;
;; - `malebolge-attach' starts `malebolge-attach-command' plus "--emacs-v1" in
;;   the transcript buffer `malebolge-buffer-name' ("*malebolge*"), whose
;;   major mode is `malebolge-transcript-mode' (derived from `comint-mode'),
;;   and creates the companion draft buffer `malebolge-draft-buffer-name'
;;   ("*malebolge-draft*") in `malebolge-draft-mode' (derived from
;;   `text-mode').
;; - Draft bindings: C-c C-c `malebolge-submit' (a steer), C-c C-f
;;   `malebolge-follow-up', C-c C-d `malebolge-set-context' (a prefix argument
;;   clears it), C-c C-a `malebolge-abort', C-c RET `malebolge-compact'
;;   (optional instructions via `read-string'), C-c C-o `malebolge-orient',
;;   C-c C-q `malebolge-quit', C-c C-h `malebolge-help'.
;; - Transcript bindings: the same eight plus C-c C-e `malebolge-draft'
;;   (show/focus the draft); `RET' focuses the draft.  The draft does not bind
;;   C-c C-e, and each mode's header names exactly what it binds.
;; - Frames are newline-terminated JSON written with `process-send-string':
;;   {"type":"input","content":...,"mode":...,"hostContext":...},
;;   {"type":"abort"}, {"type":"compact",
;;   "instructions":...}, {"type":"orient"}, {"type":"quit"}.  An input's
;;   `mode' is always `steer' or `followUp'; `hostContext' is a path string,
;;   or JSON null for a cleared context, and is omitted when there is none.
;; - Faces `malebolge-tool-face' (transcript lines starting "[tool] ") and
;;   `malebolge-status-face' (lines starting "[status] ").
;; - `header-line-format' is non-nil in both buffers.
;;
;; ASSUMED API (SL-013 PHASE-06; the topic-first chooser):
;;
;; - `malebolge-attach' with a prefix argument asks for a topic first, over the
;;   `--topics' names annotated with their model and toolset, plus one create
;;   action; then one action prompt offers open latest, choose conversation,
;;   create conversation, edit model and edit toolset.  The reserved `default'
;;   offers conversation actions only.
;; - Targets: nil for root, `new', a conversation id, `(new . TOPIC)' for a new
;;   conversation in TOPIC, and `(latest . TOPIC)' for that topic's latest.
;;   `malebolge--attach-arguments' turns each into argv before `--emacs-v1'.
;; - `malebolge--topics' parses each `--topics' row once into a plist of
;;   `:name', `:directory', `:toolset' and `:model'; `malebolge--topic-names'
;;   reads that parse.  A create sends exactly one `--set-topic' call; an edit
;;   sends one field plus its clear flag and leaves the others absent.
;; - `malebolge-set-topic-model' is a thin wrapper over the edit-model action.
;; - `malebolge--client' is the one client seam: `(malebolge--client ARGS)' runs
;;   `malebolge-attach-command' plus ARGS and returns a plist
;;   (:stdout TEXT :stderr TEXT); it signals a verb-neutral `user-error'
;;   naming ARGS on a non-zero exit and on a timeout.  No ERT case starts a
;;   real client through it.
;; - `malebolge--topic-names' reads the first tab field of each `--topics'
;;   line; `malebolge-set-topic-model' writes a topic's model through
;;   `malebolge--client'.
;; - `malebolge--conversation-candidates' parses stdout's lines: each is
;;   `id<TAB>topic<TAB>model', with an optional `<TAB>mark', offered whole.
;;   Topic and model may be empty, a mark may not, and a bare id names
;;   nothing.  `malebolge--candidate-id' names the id of such a line.
;; - `malebolge--await-exit' waits boundedly for the client to go, then
;;   deletes it.  `malebolge--detach-timeout' bounds the wait, and
;;   `malebolge--list-timeout' bounds every client call.
;; - A new attachment's host context comes from the invoking buffer's
;;   `default-directory' when it is an absolute, existing, local directory; a
;;   remote or missing one starts `absent'.  `malebolge-set-context' changes it
;;   and a prefix argument clears it, and the draft header reads it live.

;;; Code:

(require 'ert)
(require 'cl-lib)
(require 'json)

(let ((here (file-name-directory (or load-file-name buffer-file-name))))
  (load (expand-file-name "../emacs/malebolge.el" here) nil t))

;;; Fixtures

(defvar malebolge-test--capture-file nil
  "Temp file the fake attach process writes its stdin to.")

(defun malebolge-test--capture-bytes ()
  "Return the raw bytes the fake process has received so far."
  (when (and malebolge-test--capture-file
             (file-exists-p malebolge-test--capture-file))
    (with-temp-buffer
      (set-buffer-multibyte nil)
      (insert-file-contents-literally malebolge-test--capture-file)
      (buffer-string))))

(defun malebolge-test--wait ()
  "Pump process output until the fake process has copied everything it can."
  (let ((deadline (+ (float-time) 5)))
    (while (and (accept-process-output nil 0.05)
                (< (float-time) deadline)))))
(defun malebolge-test--frames ()
  "Return the captured bytes as a list of JSON strings, one per line."
  (let ((bytes (or (malebolge-test--capture-bytes) "")))
    (when (stringp bytes)
      (split-string bytes "\n" t))))

(defun malebolge-test--frame-values ()
  "Return captured lines decoded with `json-parse-string'."
  (mapcar (lambda (line) (json-parse-string line :object-type 'alist))
          (malebolge-test--frames)))

(defun malebolge-test--make-fake (&optional keep-capture)
  "Create the fake attach process, copying stdin into the capture file.
With KEEP-CAPTURE the existing capture file is reused, so a switch's
old and new processes are read from one place.  The child runs locally
even when the buffer's `default-directory' is remote, as a host-context
test may leave it."
  (unless (and keep-capture malebolge-test--capture-file)
    (setq malebolge-test--capture-file
          (make-temp-file "malebolge-ert-" nil ".stdin")))
  (let ((default-directory temporary-file-directory))
    (make-process
     :name "malebolge-test-fake"
     :buffer (current-buffer)
     :filter #'comint-output-filter
     :noquery t
     :connection-type 'pipe
     :command (list "sh" "-c" "cat > \"$0\"" malebolge-test--capture-file))))

(defconst malebolge-test--hello
  "{\"type\":\"hello\",\"mode\":\"emacs-v1\",\"protocol\":\"sl013-v1\"}"
  "The first record the framed `--emacs-v1' client prints.")

(defun malebolge-test--deliver (buffer text)
  "Deliver TEXT to BUFFER's attach process filter, as the client would."
  (with-current-buffer buffer
    (let ((proc (get-buffer-process (current-buffer))))
      (when (process-live-p proc)
        (funcall (process-filter proc) proc text)))))

(defun malebolge-test--reset ()
  "Kill the attachment's buffers, process, timer and state."
  (when (fboundp 'malebolge--cancel-startup-timer)
    (malebolge--cancel-startup-timer))
  (let* ((stderr (plist-get malebolge--attachment :stderr))
         (errors (and (processp stderr) (process-buffer stderr))))
    (when (and (processp stderr) (process-live-p stderr))
      (delete-process stderr))
    (when (buffer-live-p errors) (kill-buffer errors)))
  (setq malebolge--attachment nil)
  (dolist (name (list malebolge-buffer-name malebolge-draft-buffer-name
                      malebolge-queue-buffer-name))
    (let ((buffer (get-buffer name)))
      (when (buffer-live-p buffer)
        (let ((process (get-buffer-process buffer)))
          (when (process-live-p process) (delete-process process)))
        (kill-buffer buffer))))
  (when (and malebolge-test--capture-file
             (file-exists-p malebolge-test--capture-file))
    (delete-file malebolge-test--capture-file)
    (setq malebolge-test--capture-file nil)))

(defmacro malebolge-test--with-session (&rest body)
  "Run BODY with a live fake process, a transcript and a draft buffer.
BODY may use `malebolge-test--capture-file', `malebolge-test--wait',
`malebolge-test--frames', `malebolge-test--frame-values', and the
let-bound variables `transcript' and `draft'.  Both buffers are
created by `malebolge-attach' against the fake process."
  (declare (indent 0) (debug t))
  `(let* ((malebolge-attach-command (list "true"))
          (malebolge-test--capture-file nil)
          (draft-buffer-name (and (boundp 'malebolge-draft-buffer-name)
                                  malebolge-draft-buffer-name))
          (transcript nil)
          (draft nil))
     (unwind-protect
         (progn
           (malebolge-test--reset)
           (cl-letf (((symbol-function 'malebolge--start-client)
                      (lambda (buffer _arguments)
                        (with-current-buffer buffer
                          (cons (malebolge-test--make-fake) nil)))))
             (malebolge-attach))
           (setq transcript (get-buffer malebolge-buffer-name)
                 draft (and draft-buffer-name (get-buffer draft-buffer-name)))
           ;; The framed client's first record: after it the channel is live.
           (malebolge-test--deliver transcript (concat malebolge-test--hello "\n"))
           ,@body)
       (malebolge-test--reset))))

(defun malebolge-test--insert-draft (text)
  "Replace the draft buffer text with TEXT, leaving point at end."
  (with-current-buffer malebolge-draft-buffer-name
    (erase-buffer)
    (insert text)
    (goto-char (point-max))))

(defun malebolge-test--draft-text ()
  "Return the draft buffer text."
  (with-current-buffer malebolge-draft-buffer-name (buffer-string)))

(defun malebolge-test--submit ()
  "Submit the draft from within the draft buffer."
  (with-current-buffer malebolge-draft-buffer-name
    (call-interactively #'malebolge-submit)))

;;; EX-1: framed submit

(ert-deftest malebolge-submit-writes-one-input-frame ()
  "C-c C-c writes exactly one input frame with the verbatim draft text."
  (malebolge-test--with-session
    (let ((text "  lead\n\n/slash\ntrail  "))
      (malebolge-test--insert-draft text)
      (malebolge-test--submit)
      (malebolge-test--wait)
      (let ((frames (malebolge-test--frames)))
        (should (= 1 (length frames)))
        (should (string-suffix-p "\n" (malebolge-test--capture-bytes)))
        (let ((frame (car (malebolge-test--frame-values))))
          (should (equal "input" (alist-get 'type frame)))
          (should (equal text (alist-get 'content frame)))
          (should (string-match-p "\\`[0-9a-f]\\{32\\}\\.[0-9a-f]\\{64\\}\\'"
                                  (alist-get 'requestId frame)))))
      ;; Sent is not acknowledged: the draft stays until the daemon says so.
      (should (equal text (malebolge-test--draft-text))))))

(ert-deftest malebolge-submit-refuses-whitespace-only-draft ()
  "An all-whitespace draft is refused and written nowhere."
  (malebolge-test--with-session
    (let ((text " \n\t\n  "))
      (malebolge-test--insert-draft text)
      (should-error (malebolge-test--submit) :type 'user-error)
      (malebolge-test--wait)
      (should (= 0 (length (malebolge-test--frames))))
      (should (equal text (malebolge-test--draft-text))))))

(ert-deftest malebolge-submit-from-transcript-sends-the-draft ()
  "Submitting with the transcript current sends the draft, untouched transcript."
  (malebolge-test--with-session
    (let ((text "the draft, not the transcript"))
      (malebolge-test--insert-draft text)
      (with-current-buffer transcript
        (goto-char (point-max))
        (let ((before (buffer-string)))
          (call-interactively #'malebolge-submit)
          (malebolge-test--wait)
          (should (equal before (buffer-string)))))
      (let ((frames (malebolge-test--frames)))
        (should (= 1 (length frames)))
        (let ((frame (car (malebolge-test--frame-values))))
          (should (equal "input" (alist-get 'type frame)))
          (should (equal text (alist-get 'content frame)))))
      ;; Nothing the transcript shows clears the draft: only an acknowledgement does.
      (should (equal text (malebolge-test--draft-text))))))

(ert-deftest malebolge-transcript-refuses-comint-eof-and-signal-keys ()
  "C-d, C-c C-z and C-c C-\\\\ signal and write nothing.
`C-c C-d' is no longer one of them: it chooses the host context now."
  (malebolge-test--with-session
    (dolist (key (list (kbd "C-d") (kbd "C-c C-z") (kbd "C-c C-\\")))
      (with-current-buffer transcript
        (goto-char (point-max))
        (let ((binding (key-binding key)))
          (should binding)
          (should-error (call-interactively binding) :type 'user-error))))
    (malebolge-test--wait)
    (should (= 0 (length (malebolge-test--frames))))
    (should (process-live-p (get-buffer-process transcript)))))

(ert-deftest malebolge-compact-without-instructions-sends-type-only ()
  "A non-interactive `malebolge-compact' sends {\"type\":\"compact\"}."
  (malebolge-test--with-session
    (malebolge-compact)
    (malebolge-test--wait)
    (should (equal "{\"type\":\"compact\"}\n" (malebolge-test--capture-bytes)))
    (should-not (assq 'instructions (car (malebolge-test--frame-values))))))

(ert-deftest malebolge-submit-refuses-dead-process ()
  "With a dead process, submit errors and leaves the draft intact."
  (malebolge-test--with-session
    (let ((text "keep me"))
      (malebolge-test--insert-draft text)
      (delete-process (get-buffer-process transcript))
      (should-error (malebolge-test--submit) :type 'user-error)
      (should (equal text (malebolge-test--draft-text))))))

;;; EX-2: local editing never submits

(ert-deftest malebolge-session-fixture-is-live ()
  "The fixture itself provides a live process and both buffers."
  (malebolge-test--with-session
    (should (buffer-live-p transcript))
    (should (process-live-p (get-buffer-process transcript)))
    (should (buffer-live-p draft))
    (should (eq (with-current-buffer transcript major-mode)
                'malebolge-transcript-mode))
    (should (eq (with-current-buffer draft major-mode)
                'malebolge-draft-mode))))

(ert-deftest malebolge-draft-ret-and-yank-do-not-submit ()
  "RET and yanking multi-line text in the draft write nothing."
  (malebolge-test--with-session
    (with-current-buffer draft
      (erase-buffer)
      (insert "  lead")
      ;; Call RET through its binding: `execute-kbd-macro' does not deliver
      ;; RET faithfully under `--batch'.
      (call-interactively (key-binding (kbd "RET")))
      (insert "/slash")
      (call-interactively (key-binding (kbd "RET")))
      (insert "trail")
      (cl-letf (((symbol-function 'current-kill)
                 (lambda (&rest _) "line one\nline two\n")))
        (yank))
      (malebolge-test--wait)
      (should (= 0 (length (malebolge-test--frames))))
      (should (string-suffix-p "line one\nline two\n" (buffer-string))))))

(ert-deftest malebolge-transcript-ret-and-comint-send-input-write-nothing ()
  "RET and `comint-send-input' in the transcript write zero bytes."
  (malebolge-test--with-session
    (with-current-buffer transcript
      (goto-char (point-max))
      (let ((inhibit-read-only t)) (insert "typed text"))
      (execute-kbd-macro (kbd "RET"))
      (let ((inhibit-read-only t)) (goto-char (point-max)) (insert "typed text"))
      (should-error (comint-send-input) :type 'user-error)
      (malebolge-test--wait)
      (should (= 0 (length (malebolge-test--frames))))
      ;; Focus should have moved to the draft when the draft exists.
      (when (buffer-live-p draft)
        (should (eq (window-buffer (selected-window)) draft))))))

;;; EX-3: controls send frames and preserve the draft

(ert-deftest malebolge-abort-compact-orient-quit-send-frames ()
  "Abort, compact, orient and quit write their frames and never clear the draft."
  (malebolge-test--with-session
    (let ((text "draft survives"))
      (malebolge-test--insert-draft text)
      (with-current-buffer draft
        (call-interactively #'malebolge-abort)
        (malebolge-test--wait)
        (let ((frame (car (malebolge-test--frame-values))))
          (should (equal "abort" (alist-get 'type frame)))))
      (should (equal text (malebolge-test--draft-text)))

      (malebolge-test--insert-draft text)
      (with-current-buffer draft
        (cl-letf (((symbol-function 'read-string) (lambda (&rest _) "be brief")))
          (call-interactively #'malebolge-compact)))
      (malebolge-test--wait)
      (let ((frame (car (last (malebolge-test--frame-values)))))
        (should (equal "compact" (alist-get 'type frame)))
        (should (equal "be brief" (alist-get 'instructions frame))))
      (should (equal text (malebolge-test--draft-text)))

      (malebolge-test--insert-draft text)
      (with-current-buffer draft
        (cl-letf (((symbol-function 'read-string) (lambda (&rest _) "")))
          (call-interactively #'malebolge-compact)))
      (malebolge-test--wait)
      (let ((frame (car (last (malebolge-test--frame-values)))))
        (should (equal "compact" (alist-get 'type frame)))
        (should-not (assq 'instructions frame)))
      (should (equal text (malebolge-test--draft-text)))

      (malebolge-test--insert-draft text)
      (with-current-buffer draft
        (call-interactively #'malebolge-orient))
      (malebolge-test--wait)
      (let ((frame (car (last (malebolge-test--frame-values)))))
        (should (equal '((type . "orient")) frame)))
      (should (equal text (malebolge-test--draft-text)))

      (malebolge-test--insert-draft text)
      (with-current-buffer draft
        (call-interactively #'malebolge-quit))
      (malebolge-test--wait)
      (let ((frame (car (last (malebolge-test--frame-values)))))
        (should (equal "quit" (alist-get 'type frame))))
      (should (equal text (malebolge-test--draft-text))))))

;;; EX-3: buffer-local bindings

(ert-deftest malebolge-key-bindings-are-mode-local ()
  "Both mode maps bind the documented controls, without touching comint.
Steer, follow-up and the host-context command are in both; C-c C-e is the
transcript's alone."
  (malebolge-test--with-session
    (dolist (buf (list draft transcript))
      (with-current-buffer buf
        (should (eq (lookup-key (current-local-map) (kbd "C-c C-c"))
                    'malebolge-submit))
        (should (eq (lookup-key (current-local-map) (kbd "C-c C-f"))
                    'malebolge-follow-up))
        (should (eq (lookup-key (current-local-map) (kbd "C-c C-d"))
                    'malebolge-set-context))
        (should (eq (lookup-key (current-local-map) (kbd "C-c C-a"))
                    'malebolge-abort))
        (should (eq (lookup-key (current-local-map) (kbd "C-c RET"))
                    'malebolge-compact))
        (should (eq (lookup-key (current-local-map) (kbd "C-c C-o"))
                    'malebolge-orient))
        (should (eq (lookup-key (current-local-map) (kbd "C-c C-q"))
                    'malebolge-quit))
        (should (eq (lookup-key (current-local-map) (kbd "C-c C-h"))
                    'malebolge-help))))
    (with-current-buffer transcript
      (should (eq (lookup-key (current-local-map) (kbd "C-c C-e"))
                  'malebolge-draft))
      (should (eq (lookup-key (current-local-map) (kbd "RET"))
                  'malebolge-draft)))
    (with-current-buffer draft
      (should-not (eq (lookup-key (current-local-map) (kbd "C-c C-e"))
                      'malebolge-draft)))
    (should-not (eq (lookup-key comint-mode-map (kbd "C-c C-c"))
                    'malebolge-submit))))

;;; EX-4: cues, help, draft lifetime

(defun malebolge-test--named-keys (text)
  "The key sequences TEXT names as \"C-c C-<letter>\" or \"C-c RET\"."
  (let (keys (start 0))
    (while (string-match "C-c \\(?:C-[a-z]\\|RET\\)" text start)
      (push (vconcat (kbd (match-string 0 text))) keys)
      (setq start (match-end 0)))
    keys))

(defun malebolge-test--header-line ()
  "The header line this buffer's `header-line-format' resolves to.
`format-mode-line' answers \"\" under `--batch', so the symbol and the
`:eval' form are resolved here instead."
  (let ((format header-line-format))
    (cond ((stringp format) format)
          ((symbolp format) (symbol-value format))
          ((and (consp format) (eq (car format) :eval))
           (eval (nth 1 format) t))
          (t (format-mode-line format)))))

(ert-deftest malebolge-header-lines-and-help ()
  "Each buffer's header names exactly the C-c controls that buffer binds."
  (malebolge-test--with-session
    (dolist (buf (list draft transcript))
      (with-current-buffer buf
        (let ((line (malebolge-test--header-line)))
          (let ((named (malebolge-test--named-keys line)))
            ;; One line: a header line shows a newline as ^J.
            (should-not (string-match-p "\n" line))
            ;; Every malebolge control the buffer binds under C-c is named.
            (map-keymap
             (lambda (k command)
               (when (and (symbolp command)
                          (string-prefix-p "malebolge-" (symbol-name command)))
                 (should (member (vector ?\C-c k) named))))
             (lookup-key (current-local-map) (kbd "C-c")))))))
    (let ((help (with-current-buffer draft
                  (cl-letf (((symbol-function 'display-buffer)
                             (lambda (buf &rest _) buf))
                            ((symbol-function 'message) #'ignore)
                            ;; `with-help-window' needs a live window, which
                            ;; `--batch' has none of; give it the selected one.
                            ((symbol-function 'temp-buffer-window-show)
                             (lambda (_buf &rest _) (selected-window))))
                    (call-interactively #'malebolge-help))
                  (with-current-buffer (help-buffer)
                    (let ((text (buffer-string)))
                      (setq buffer-read-only nil)
                      text)))))
      (should (string-match-p "C-c C-c" help))
      (kill-buffer (help-buffer)))))

(ert-deftest malebolge-draft-header-omits-the-transcript-only-key ()
  "The draft header never advertises C-c C-e, which only the transcript binds.
Both headers advertise steer, follow-up and the host-context key."
  (malebolge-test--with-session
    (with-current-buffer draft
      (let ((line (malebolge-test--header-line)))
        (should (string-match-p "C-c C-c steer" line))
        (should (string-match-p "C-c C-f follow-up" line))
        (should (string-match-p "C-c C-d context" line))
        (should-not (string-match-p "C-c C-e" line))))
    (with-current-buffer transcript
      (let ((line (malebolge-test--header-line)))
        (should (string-match-p "C-c C-c steer" line))
        (should (string-match-p "C-c C-f follow-up" line))
        (should (string-match-p "C-c C-d context" line))
        (should (string-match-p "C-c C-e draft" line))))))

(ert-deftest malebolge-help-names-both-delivery-modes-and-the-context-key ()
  "Help agrees with the headers: steer, follow-up and the context command.
It also says C-c C-e is the transcript's way back to the draft."
  (malebolge-test--with-session
    (with-current-buffer draft
      (cl-letf (((symbol-function 'display-buffer)
                 (lambda (buf &rest _) buf))
                ((symbol-function 'message) #'ignore)
                ((symbol-function 'temp-buffer-window-show)
                 (lambda (_buf &rest _) (selected-window))))
        (call-interactively #'malebolge-help))
      (with-current-buffer (help-buffer)
        (let ((text (buffer-string)))
          (setq buffer-read-only nil)
          (should (string-match-p "C-c C-c" text))
          (should (string-match-p "C-c C-f" text))
          (should (string-match-p "steer" text))
          (should (string-match-p "follow-up" text))
          (should (string-match-p "C-c C-d" text))
          (should (string-match-p "C-c C-e" text))))
      (kill-buffer (help-buffer)))))

;;; SL-013 PHASE-07: the major mode's docstring is the operator's key list

(defun malebolge-test--bound-keys (map &optional prefix)
  "The key sequences MAP binds, spelled as `key-description' spells them.
PREFIX is the sequence that reaches MAP, empty at the top.  An entry
bound to a keymap is a prefix key and is walked; `remap' is skipped,
because it rebinds one of comint's own keys to a refusal rather than
offering the operator a control of its own.  MAP's parent is cut off:
comint's own keys and menus are not this mode's controls, and the parent
is only linked once a test has activated the mode."
  (let ((map (let ((own (copy-keymap map)))
               (set-keymap-parent own nil)
               own))
        keys)
    (map-keymap
     (lambda (event definition)
       (let ((sequence (vconcat prefix (vector event))))
         (cond ((eq event 'remap))
               ((keymapp definition)
                (setq keys (append keys
                                   (malebolge-test--bound-keys
                                    definition sequence))))
               (t (push (key-description sequence) keys)))))
     map)
    keys))

(ert-deftest malebolge-mode-docstring-names-every-bound-key ()
  "Every key either mode map binds is named in the transcript docstring.
`C-h m' shows that docstring to the operator, so a control added to a
map and not to the docstring is one they only find by accident.  The
walk reaches the leaves under the C-c prefix, and skips the keys comint
owns that the transcript remaps to a refusal."
  (let ((doc (documentation 'malebolge-transcript-mode))
        (transcript (malebolge-test--bound-keys
                     malebolge-transcript-mode-map))
        (draft (malebolge-test--bound-keys malebolge-draft-mode-map)))
    (should (stringp doc))
    ;; A walk that returned nothing, or that named only the C-c prefix,
    ;; would make the loop below vacuous: these two fix its floor.
    (should (member "C-c C-c" transcript))
    (should (member "RET" transcript))
    ;; The transcript binds one key the draft does not, and the walk tells
    ;; the two maps apart rather than reporting a union of them.
    (should (member "C-c C-e" transcript))
    (should-not (member "C-c C-e" draft))
    (should (member "C-c C-c" draft))
    (dolist (key (append transcript draft))
      (should (string-match-p (regexp-quote key) doc)))
    ;; A header line shows the one-line summary rather than the docstring, so
    ;; every control it claims is one the matching map binds.  RET is the
    ;; docstring's alone: no summary offers it.
    (dolist (key draft)
      (when (string-prefix-p "C-c " key)
        (should (string-match-p (regexp-quote key)
                                malebolge--draft-key-summary))))
    (dolist (key transcript)
      (when (string-prefix-p "C-c " key)
        (should (string-match-p (regexp-quote key)
                                malebolge--transcript-key-summary))))))

(ert-deftest malebolge-draft-survives-process-exit ()
  "The draft, and its text, outlive the attach process."
  (malebolge-test--with-session
    (malebolge-test--insert-draft "still here")
    (delete-process (get-buffer-process transcript))
    (malebolge-test--wait)
    (should (buffer-live-p draft))
    (should (equal "still here" (malebolge-test--draft-text)))))

(ert-deftest malebolge-draft-never-receives-process-output ()
  "Transcript output leaves the draft untouched."
  (malebolge-test--with-session
    (malebolge-test--insert-draft "my draft")
    (let ((before (malebolge-test--draft-text)))
      (with-current-buffer transcript
        (when (fboundp 'comint-output-filter)
          (let ((proc (get-buffer-process transcript)))
            (when (process-live-p proc)
              (comint-output-filter proc "streamed assistant text\n")))))
      (malebolge-test--wait)
      (should (equal before (malebolge-test--draft-text)))
      (should (string-search "streamed assistant text"
                             (with-current-buffer transcript (buffer-string)))))))

;;; EX-6: transcript faces

(ert-deftest malebolge-transcript-faces-distinguish-labels ()
  "Tool and status lines carry their faces; plain lines carry neither."
  (malebolge-test--with-session
    (with-current-buffer transcript
      (let ((start (point-max)))
        (comint-output-filter (get-buffer-process (current-buffer))
                              "[tool] grep {}\n[status] connected\nplain\n")
        (goto-char start)
        (when (fboundp 'font-lock-ensure)
          (let ((font-lock-support-mode nil))
            (font-lock-ensure)))
        (let* ((tool-pos (+ start 1))
               (status-pos (save-excursion
                             (goto-char start)
                             (search-forward "[status]")
                             (line-beginning-position)))
               (plain-pos (save-excursion
                            (goto-char start)
                            (search-forward "plain")
                            (line-beginning-position)))
               (face-at (lambda (pos)
                          (or (get-text-property pos 'face)
                              (get-text-property pos 'font-lock-face)))))
          (should (memq 'malebolge-tool-face
                        (list (funcall face-at tool-pos))))
          (should (memq 'malebolge-status-face
                        (list (funcall face-at status-pos))))
          (should-not (memq 'malebolge-tool-face
                            (list (funcall face-at plain-pos))))
          (should-not (memq 'malebolge-status-face
                            (list (funcall face-at plain-pos)))))))))

;;; Speaker faces

(defun malebolge-test--line-face (text)
  "Return the transcript face on the first line containing TEXT.
`face' (font-lock keywords) wins over `font-lock-face', as in display; a
list of faces is reduced to its first, the one display lets win."
  (with-current-buffer malebolge-buffer-name
    (when (fboundp 'font-lock-ensure)
      (let ((font-lock-support-mode nil))
        (font-lock-ensure)))
    (save-excursion
      (goto-char (point-min))
      (search-forward text)
      (let* ((pos (line-beginning-position))
             (face (or (get-text-property pos 'face)
                       (get-text-property pos 'font-lock-face))))
        (if (consp face) (car face) face)))))

(ert-deftest malebolge-speaker-faces-follow-turns ()
  "Each turn's label and body take its speaker's face."
  (malebolge-test--with-session
    (malebolge-test--feed "You:\nhello\nsecond line\n\nSatan:\nanswer one\nanswer two\n\n")
    (should (eq 'malebolge-user-face (malebolge-test--line-face "You:")))
    (should (eq 'malebolge-user-face (malebolge-test--line-face "second line")))
    (should (eq 'malebolge-satan-face (malebolge-test--line-face "Satan:")))
    (should (eq 'malebolge-satan-face (malebolge-test--line-face "answer two")))))

(ert-deftest malebolge-speaker-faces-span-chunks ()
  "A label split across chunks still opens a turn; later chunks continue it."
  (malebolge-test--with-session
    (malebolge-test--feed "You:\nq\n\nSat")
    (malebolge-test--feed "an:\nstreamed ")
    (malebolge-test--feed "text\n")
    (malebolge-test--feed "next chunk\n")
    (should (eq 'malebolge-satan-face (malebolge-test--line-face "Satan:")))
    (should (eq 'malebolge-satan-face (malebolge-test--line-face "streamed text")))
    (should (eq 'malebolge-satan-face (malebolge-test--line-face "next chunk")))))

(ert-deftest malebolge-speaker-faces-yield-to-tool-lines ()
  "Tool lines keep their face inside a turn; a resumed turn is SATAN's."
  (malebolge-test--with-session
    (malebolge-test--feed "Satan:\nbefore\n[tool] grep {}\nSatan (continued):\nafter\n")
    (should (eq 'malebolge-tool-face (malebolge-test--line-face "[tool]")))
    (should (eq 'malebolge-satan-face (malebolge-test--line-face "Satan (continued):")))
    (should (eq 'malebolge-satan-face (malebolge-test--line-face "after")))))

(ert-deftest malebolge-thread-face-colours-post-lines-and-bodies ()
  "A post's header opens a thread turn; a reap and a wake have their own faces.
The post's body never keeps the previous speaker's colour, the reap line's
warning wins over the thread face it starts with, and a wake's body is not
coloured as SATAN's turn or the operator's."
  (malebolge-test--with-session
    (malebolge-test--feed
     (concat "Satan:\nhi\n"
             "[thread] post from 12 (research)\nbody line\n"
             "[thread] family 12/340 reaped: 5 active (cap 4)\n"
             "[wake] scheduled by 12 (seclude)\nwake intent\n"))
    (should (eq 'malebolge-thread-face
                (malebolge-test--line-face
                 "[thread] post from 12 (research)")))
    (should (eq 'malebolge-thread-face (malebolge-test--line-face "body line")))
    (should (eq 'malebolge-reap-face
                (malebolge-test--line-face
                 "[thread] family 12/340 reaped")))
    (should (eq 'malebolge-wake-face
                (malebolge-test--line-face
                 "[wake] scheduled by 12 (seclude)")))
    (should (eq 'malebolge-wake-face
                (malebolge-test--line-face "wake intent")))
    ;; A wake is input SATAN made, like a post: it reads as one by default.
    (should (eq 'malebolge-thread-face
                (face-attribute 'malebolge-wake-face :inherit)))))

(ert-deftest malebolge-reload-replaces-font-lock-keywords ()
  "Reloading malebolge.el over a stale keyword list brings in the new rules.
An upgrade is a reload into a running Emacs, so a `defvar' would keep the
old list and `[thread]' lines would stay uncoloured."
  (let ((malebolge--font-lock-keywords '(("^stale$" 0 'default t))))
    (load (locate-library "malebolge.el") nil t)
    (should (assoc "^\\[thread\\] .*$" malebolge--font-lock-keywords))))

;;; EX-5: output following is per window

(defun malebolge-test--feed (text)
  "Insert TEXT into the transcript through its comint output filter."
  (with-current-buffer malebolge-buffer-name
    (let ((proc (get-buffer-process (current-buffer))))
      (if (process-live-p proc)
          (comint-output-filter proc text)
        (let ((inhibit-read-only t)) (goto-char (point-max)) (insert text))))))

(defun malebolge-test--feed-lines (count)
  "Insert COUNT numbered output lines through the real output filter."
  (dotimes (i count)
    (malebolge-test--feed (format "line %03d\n" i))))

(defun malebolge-test--redisplay ()
  "Give window state a chance to settle.
Under `--batch' `(redisplay t)' does not recompute `window-start'; the
tests therefore assert marker positions (`window-point', `window-start')
only, which comint's output filter moves directly."
  (redisplay t)
  (sit-for 0))

(defmacro malebolge-test--with-transcript-frame (&rest body)
  "Run BODY with a frame sized for two transcript windows and a draft window.
BODY sees `w1' (the transcript window kept at the end) and `w2' (a
transcript window reading older text); the draft window stays selected."
  (declare (indent 0) (debug t))
  `(let ((frame (selected-frame)))
     (set-frame-size frame 80 20)
     (unwind-protect
         (progn ,@body)
       (delete-other-windows))))

(ert-deftest malebolge-transcript-disables-scroll-to-bottom ()
  "The transcript does not auto-scroll comint to the bottom on output."
  (malebolge-test--with-session
    (with-current-buffer transcript
      (should-not comint-scroll-to-bottom-on-output))))

(ert-deftest malebolge-follow-only-windows-at-end ()
  "Only transcript windows showing the old end follow new output."
  (malebolge-test--with-session
    (malebolge-test--with-transcript-frame
      (malebolge-test--insert-draft "draft stays put")
      (malebolge-test--feed-lines 200)
      (malebolge-test--redisplay)
      (delete-other-windows)
      (set-window-buffer (selected-window) draft)
      (let* ((draft-window (selected-window))
             (w1 (split-window-below))
             (w2 (split-window-below)))
        (set-window-buffer w1 transcript)
        (set-window-buffer w2 transcript)
        ;; W1 sits at the end of the transcript; W2 reads older text.
        (set-window-point w1 (point-max))
        (with-current-buffer transcript
          (set-window-start w1 (max (point-min) (- (point-max) 4))))
        (set-window-point w2 (point-min))
        (set-window-start w2 (point-min))
        (select-window draft-window)
        (malebolge-test--redisplay)
        (let ((w2-start (window-start w2))
              (w2-point (window-point w2)))
          (malebolge-test--feed-lines 5)
          (malebolge-test--redisplay)
          (let ((end (with-current-buffer transcript (point-max))))
            (should (= end (window-point w1)))
            (should (= w2-start (window-start w2)))
            (should (= w2-point (window-point w2))))
          (should (eq draft (window-buffer (selected-window))))
          (should (eq (selected-window) draft-window)))))))

(ert-deftest malebolge-follow-selected-window-reading-older-text ()
  "A selected transcript window reading older text keeps its place.
Only a window whose point is at the end follows output."
  (malebolge-test--with-session
    (malebolge-test--with-transcript-frame
      (malebolge-test--insert-draft "draft stays put")
      (malebolge-test--feed-lines 200)
      (malebolge-test--redisplay)
      (delete-other-windows)
      (set-window-buffer (selected-window) draft)
      (let* ((draft-window (selected-window))
             (w1 (split-window-below))
             (w2 (split-window-below)))
        (set-window-buffer w1 transcript)
        (set-window-buffer w2 transcript)
        ;; W1 sits at the end of the transcript; W2, which we select, reads
        ;; older text.
        (set-window-point w1 (point-max))
        (with-current-buffer transcript
          (set-window-start w1 (max (point-min) (- (point-max) 4)))
          (goto-char (point-min)))
        (set-window-point w2 (point-min))
        (set-window-start w2 (point-min))
        (select-window w2)
        (malebolge-test--redisplay)
        (let ((w1-start (window-start w1))
              (w2-start (window-start w2))
              (w2-point (window-point w2)))
          (malebolge-test--feed-lines 5)
          (malebolge-test--redisplay)
          (let ((end (with-current-buffer transcript (point-max))))
            (should (= end (window-point w1)))
            (should (>= (window-point w1) w1-start))
            (should (= w2-start (window-start w2)))
            (should (= w2-point (window-point w2))))
          (should (eq w2 (selected-window))))))))

;;; EX-5: reattachment

(ert-deftest malebolge-reattach-live-reuses-buffers ()
  "Attaching to a live process reuses the process and the transcript."
  (malebolge-test--with-session
    (malebolge-test--feed "hello again\n")
    (let ((proc (get-buffer-process transcript))
          (text (with-current-buffer transcript (buffer-string))))
      (malebolge-attach)
      (should (eq proc (get-buffer-process transcript)))
      (should (equal text (with-current-buffer transcript (buffer-string))))
      (should (eq transcript (get-buffer malebolge-buffer-name)))
      (should (eq draft (get-buffer malebolge-draft-buffer-name))))))

(ert-deftest malebolge-reattach-dead-clears-transcript-keeps-draft ()
  "A dead-process reattach clears the transcript before restarting."
  (malebolge-test--with-session
    (malebolge-test--feed "old snapshot\n")
    (malebolge-test--insert-draft "keep me")
    (delete-process (get-buffer-process transcript))
    (let ((seen nil))
      (cl-letf (((symbol-function 'malebolge--start-client)
                 (lambda (buffer _arguments)
                   (setq seen (with-current-buffer buffer (buffer-string)))
                   (with-current-buffer buffer
                     (cons (malebolge-test--make-fake) nil)))))
        (malebolge-attach))
      (should seen)
      (should (equal "" seen)))
    (should (equal "keep me" (malebolge-test--draft-text)))
    (should (process-live-p (get-buffer-process transcript)))
    (should-not (string-match-p "old snapshot"
                                (with-current-buffer transcript
                                  (buffer-string))))))

(ert-deftest malebolge-reattach-failure-keeps-draft ()
  "A failed process start reports a status line and keeps the draft."
  (malebolge-test--with-session
    (malebolge-test--feed "old snapshot\n")
    (malebolge-test--insert-draft "survives")
    (delete-process (get-buffer-process transcript))
    (cl-letf (((symbol-function 'malebolge--start-client)
               (lambda (&rest _)
                 (signal 'file-missing '("Opening process input file" "nope")))))
      (malebolge-attach))
    (should (equal "survives" (malebolge-test--draft-text)))
    (with-current-buffer transcript
      (should (string-match-p "\\[status\\] " (buffer-string))))))

;;; SL-002 PHASE-03: the target picker

(defvar malebolge-test--offered nil
  "The candidate collection the last stubbed `completing-read' received.")

(defvar malebolge-test--messages nil
  "Every message the stubbed `message' was given, newest first.")

(defvar malebolge-test--prompts nil
  "Every prompt the stubbed `completing-read' was given, newest first.
Each offer is a plist of :prompt, :collection, :require-match and :default.")

(defvar malebolge-test--client-calls nil
  "The args each stubbed `malebolge--client' call received, newest first.")

(defvar malebolge-test--topics-listing
  '(:stdout "default\t\t\t\nwork\t/tmp/work\t\t\n" :stderr "")
  "A `--topics' reply: `default' first, as the daemon prints it.")

(defun malebolge-test--offer (prefix)
  "The recorded prompt offer whose prompt starts with PREFIX, or nil."
  (cl-find-if (lambda (offer) (string-prefix-p prefix (plist-get offer :prompt)))
              malebolge-test--prompts))

(defun malebolge-test--answer-prompt (prompt collection answer)
  "What the stubbed `completing-read' answers for PROMPT over COLLECTION.
ANSWER is a string, a function of PROMPT and COLLECTION, or an alist
mapping a prompt prefix to either."
  (cond ((functionp answer) (funcall answer prompt collection))
        ((and (consp answer) (consp (car answer)))
         (let ((entry (cl-find-if (lambda (offered)
                                    (string-prefix-p (car offered) prompt))
                                  answer)))
           (unless entry
             (error "no stubbed answer for the prompt %S" prompt))
           (malebolge-test--answer-prompt prompt collection (cdr entry))))
        (t answer)))

(defun malebolge-test--answer-client (args answers)
  "The stubbed `malebolge--client' reply for ARGS, recording the call.
ANSWERS is an alist of argv lists to reply plists; an ARGS no entry names
is an error, so a test fails loudly rather than inventing a reply."
  (push args malebolge-test--client-calls)
  (let ((entry (assoc args answers)))
    (unless entry
      (error "unexpected client call: %S" args))
    (cdr entry)))

(defmacro malebolge-test--with-prompts (answer &rest body)
  "Run BODY with `completing-read', `read-string' and `message' stubbed.
ANSWER is what every prompt answers: a string, a function of the prompt
and the collection, or an alist of prompt prefixes to either.  BODY reads
the offers from `malebolge-test--prompts' (see `malebolge-test--offer')
and the messages from `malebolge-test--messages'.  Each offer also
records `:extra', the `completion-extra-properties' in force."
  (declare (indent 1) (debug t))
  `(let ((malebolge-test--offered nil)
         (malebolge-test--messages nil)
         (malebolge-test--prompts nil)
         (malebolge-test--prompt-answers ,answer))
     (cl-letf (((symbol-function 'completing-read)
                (lambda (prompt collection &optional _predicate require-match
                                _initial _hist default &rest _)
                  (push (list :prompt prompt :collection collection
                              :require-match require-match :default default
                              :extra completion-extra-properties)
                        malebolge-test--prompts)
                  (setq malebolge-test--offered collection)
                  (malebolge-test--answer-prompt
                   prompt collection malebolge-test--prompt-answers)))
               ((symbol-function 'read-string)
                (lambda (prompt &optional _initial _history _default &rest _)
                  (push (list :prompt prompt :collection nil
                              :require-match nil :default nil :extra nil)
                        malebolge-test--prompts)
                  (malebolge-test--answer-prompt
                   prompt nil malebolge-test--prompt-answers)))
               ((symbol-function 'message)
                (lambda (string &rest args)
                  (push (apply #'format-message string args)
                        malebolge-test--messages)))
               ((symbol-function 'redisplay) #'ignore))
       ,@body)))

(defmacro malebolge-test--with-client-choice (answers answer &rest body)
  "Run BODY with `malebolge--client' answering from ANSWERS.
ANSWERS is an alist of argv lists to reply plists.  BODY reads the calls
from `malebolge-test--client-calls', each offer from `malebolge-test--offer'
and each message from `malebolge-test--messages'.
Both tables are bound under `malebolge-test--' names of their own: a
stub that bound `answers' would capture a caller's variable of that
name, and hand the client's replies to a prompt."
  (declare (indent 2) (debug t))
  `(let ((malebolge-test--client-calls nil)
         (malebolge-test--client-replies ,answers))
     (cl-letf (((symbol-function 'malebolge--client)
                (lambda (args)
                  (malebolge-test--answer-client
                   args malebolge-test--client-replies))))
       (malebolge-test--with-prompts ,answer ,@body))))

(defmacro malebolge-test--with-fast-detach (&rest body)
  "Run BODY with the detach wait too short to notice, but still bounded."
  (declare (indent 0) (debug t))
  `(let ((malebolge--detach-timeout 0.2))
     ,@body))

(defun malebolge-test--started-args (thunk)
  "Run THUNK, returning the argv the attach client was started with."
  (let (started)
    (cl-letf (((symbol-function 'malebolge--start-client)
               (lambda (buffer arguments)
                 (setq started arguments)
                 (with-current-buffer buffer
                   (cons (malebolge-test--make-fake t) nil)))))
      (funcall thunk))
    started))

;;; The argv a target names

(ert-deftest malebolge-attach-arguments-name-each-target ()
  "Root, `new', a topic's latest and a new conversation each shape argv.
The target reaches the command before --emacs-v1; `(latest . TOPIC)' names
the topic without --new, and `(new . TOPIC)' names it with --new."
  (should (equal '("--emacs-v1") (malebolge--attach-arguments nil)))
  (should (equal '("--new" "--emacs-v1") (malebolge--attach-arguments "new")))
  (should (equal '("--topic" "work" "--new" "--emacs-v1")
                 (malebolge--attach-arguments '(new . "work"))))
  (should (equal '("--topic" "work" "--emacs-v1")
                 (malebolge--attach-arguments '(latest . "work"))))
  (should (equal '("--conversation" "7" "--emacs-v1")
                 (malebolge--attach-arguments "7"))))

(ert-deftest malebolge-target-labels-read-in-a-message ()
  "A target reads as prose when it is reported."
  (should (equal "a new conversation" (malebolge--target-label "new")))
  (should (equal "a new conversation in work"
                 (malebolge--target-label '(new . "work"))))
  (should (equal "the latest conversation in work"
                 (malebolge--target-label '(latest . "work"))))
  (should (equal "conversation 7" (malebolge--target-label "7"))))

;;; Candidates come from stdout only

(ert-deftest malebolge-candidates-keep-only-the-listing-lines ()
  "Only whole id/topic/model lines are candidates; prose and bare ids never are.
Topic and model may be empty, and a marked line is offered whole (SL-010)."
  (should (equal '("9\twork\tfaux/faux-1" "0\tdefault\tfaux/faux-1" "3\t\t")
                 (malebolge--conversation-candidates
                  "9\twork\tfaux/faux-1\n0\tdefault\tfaux/faux-1\n\n3\t\t\n")))
  (should (equal '("0\tdefault\tfaux/faux-1")
                 (malebolge--conversation-candidates
                  (concat "0\tdefault\tfaux/faux-1\n"
                          "the listing was truncated: older conversations"
                          " are not shown\n"))))
  ;; A leading space, prose and a bare id are all no candidates.
  (should-not (malebolge--conversation-candidates
               " 7\tdefault\tm\nnew\n7\n")))

(ert-deftest malebolge-candidates-offer-marked-lines-whole-and-reject-malformed-ones ()
  "A marked line is a candidate offered whole; its id is what it attaches to.
An empty mark is malformed, and so is a three-field line with no id."
  (should (equal '("14\twork\t\tforked from 12" "13\tdefault\tfaux/faux-1\tfork of 12")
                 (malebolge--conversation-candidates
                  "14\twork\t\tforked from 12\n13\tdefault\tfaux/faux-1\tfork of 12\n")))
  ;; Empty topic and model, no mark: still a line the daemon printed.
  (should (equal '("7\t\t")
                 (malebolge--conversation-candidates "7\t\t\n")))
  ;; An empty mark, a non-numeric id and a prose line are all refused.
  (should-not (malebolge--conversation-candidates
               "14\tdefault\tm\t\nx\twork\tm\nnew\n"))
  (should (equal "14" (malebolge--candidate-id "14\twork\t\tforked from 12")))
  (should (equal "7" (malebolge--candidate-id "7\t\t")))
  (should-not (malebolge--candidate-id "new"))
  (should-not (malebolge--candidate-id "7"))
  (should-not (malebolge--candidate-id " 7\tdefault\tm"))
  (should-not (malebolge--candidate-id "14\tdefault\tm\t")))

;;; The topic-first chooser

(defun malebolge-test--topic-replies (&rest extra)
  "The client replies a topic-first chooser needs, plus EXTRA pairs.
`--topics' holds the reserved `default' and a `work' topic with a
directory, toolset and model."
  (append
   (list (cons '("--topics")
               '(:stdout "default\t\t\t\nwork\t/tmp/work\tmail\tfaux/faux-2\n"
                 :stderr "")))
   extra))

(defun malebolge-test--chooser-answers (action &optional conversation)
  "The prompt answers that choose `work' and then ACTION.
CONVERSATION is the line the conversation prompt answers with."
  (append (list (cons "Topic: " "work")
                (cons "Action on topic work: " action))
          (when conversation
            (list (cons "Conversation in work: " conversation)))))

(ert-deftest malebolge-the-topic-prompt-comes-first-and-offers-one-create-action ()
  "The first prompt is the topic, over the plain names plus the create label.
No conversation listing is asked until an action chooses one."
  (malebolge-test--with-session
    (malebolge-test--with-client-choice
        (malebolge-test--topic-replies)
        (malebolge-test--chooser-answers "open the latest conversation")
      (malebolge-test--with-fast-detach
        (malebolge-test--started-args (lambda () (malebolge-attach '(4)))))
      (let ((topic-ask (malebolge-test--offer "Topic: ")))
        (should topic-ask)
        (should (equal '("default" "work" "+ create a topic")
                       (plist-get topic-ask :collection))))
      (should (string-prefix-p
               "Topic: "
               (plist-get (car (last malebolge-test--prompts)) :prompt)))
      (should (malebolge-test--offer "Action on topic work: "))
      (should-not (cl-some (lambda (args) (member "--list" args))
                           malebolge-test--client-calls)))))

(ert-deftest malebolge-a-chosen-conversation-lists-that-topic-and-messages-stderr ()
  "Choose conversation asks --list --topic NAME and offers stdout's ids.
The truncation prose is a message; the target is the chosen line's id."
  (malebolge-test--with-session
    (malebolge-test--with-client-choice
        (malebolge-test--topic-replies
         (cons '("--list" "--topic" "work")
               '(:stdout "9\twork\tfaux/faux-1\n7\twork\tfaux/faux-1\n"
                 :stderr "the listing was truncated: older conversations are not shown\n")))
        (malebolge-test--chooser-answers "choose a conversation"
                                         "7\twork\tfaux/faux-1")
      (let ((started (malebolge-test--with-fast-detach
                       (malebolge-test--started-args
                        (lambda () (malebolge-attach '(4)))))))
        (should (equal '("9\twork\tfaux/faux-1" "7\twork\tfaux/faux-1")
                       (plist-get (malebolge-test--offer "Conversation in work: ")
                                  :collection)))
        (should (cl-some (lambda (message) (string-match-p "truncated" message))
                         malebolge-test--messages))
        (should (equal '("--conversation" "7" "--emacs-v1") started))))))

(ert-deftest malebolge-opening-the-latest-conversation-asks-only-the-topic ()
  "Open latest lists nothing: --topic NAME attaches that topic's latest."
  (malebolge-test--with-session
    (malebolge-test--with-client-choice
        (malebolge-test--topic-replies)
        (malebolge-test--chooser-answers "open the latest conversation")
      (let ((started (malebolge-test--with-fast-detach
                       (malebolge-test--started-args
                        (lambda () (malebolge-attach '(4)))))))
        (should (equal '("--topic" "work" "--emacs-v1") started))
        (should-not (cl-some (lambda (args) (member "--list" args))
                             malebolge-test--client-calls))))))

(ert-deftest malebolge-creating-a-conversation-in-a-topic-names-it-in-argv ()
  "Create conversation sends --topic NAME --new through the one argv builder."
  (malebolge-test--with-session
    (malebolge-test--with-client-choice
        (malebolge-test--topic-replies)
        (malebolge-test--chooser-answers "create a conversation")
      (let ((started (malebolge-test--with-fast-detach
                       (malebolge-test--started-args
                        (lambda () (malebolge-attach '(4)))))))
        (should (equal '("--topic" "work" "--new" "--emacs-v1") started))))))

(ert-deftest malebolge-the-reserved-topic-offers-conversation-actions-only ()
  "`default' offers no topic write, and a conversation created under it names it."
  (malebolge-test--with-session
    (malebolge-test--with-client-choice
        (malebolge-test--topic-replies)
        '(("Topic: " . "default")
          ("Action on topic default: " . "create a conversation"))
      (let ((started (malebolge-test--with-fast-detach
                       (malebolge-test--started-args
                        (lambda () (malebolge-attach '(4)))))))
        (should (equal '("open the latest conversation" "choose a conversation"
                         "create a conversation")
                       (plist-get (malebolge-test--offer
                                   "Action on topic default: ")
                                  :collection)))
        (should (equal '("--topic" "default" "--new" "--emacs-v1") started))))))

(ert-deftest malebolge-picker-attaches-to-a-marked-id ()
  "The picker attaches to a marked id: a marked line is offered whole and
the client starts with the bare id it names."
  (malebolge-test--with-session
    (malebolge-test--with-client-choice
        (malebolge-test--topic-replies
         (cons '("--list" "--topic" "work")
               (list :stdout
                     (concat "14\twork\t\tforked from 12\n"
                             "13\twork\tfaux/faux-1\tfork of 12\n"
                             "12\twork\tfaux/faux-1\n")
                     :stderr "")))
        (malebolge-test--chooser-answers "choose a conversation"
                                         "14\twork\t\tforked from 12")
      (let ((started (malebolge-test--with-fast-detach
                       (malebolge-test--started-args
                        (lambda () (malebolge-attach '(4)))))))
        (should (equal '("14\twork\t\tforked from 12"
                         "13\twork\tfaux/faux-1\tfork of 12"
                         "12\twork\tfaux/faux-1")
                       malebolge-test--offered))
        (should (equal '("--conversation" "14" "--emacs-v1") started))))))

;;; The fixed order: topic, action, draft check, detach, attach

(ert-deftest malebolge-a-refused-switch-keeps-the-attachment-and-context ()
  "A non-empty draft refuses the switch before detaching.
The attachment, its host context and the draft all survive untouched, and
nothing is sent."
  (malebolge-test--with-session
    (malebolge--set-state :context "/tmp/prior-project/")
    (malebolge-test--with-client-choice
        (malebolge-test--topic-replies)
        (malebolge-test--chooser-answers "open the latest conversation")
      (malebolge-test--insert-draft "unsent words")
      (malebolge-test--with-fast-detach
        (should-error (malebolge-attach '(4)) :type 'user-error))
      (malebolge-test--wait)
      (should-not (malebolge-test--frames))
      (should (process-live-p (get-buffer-process transcript)))
      (should (equal "unsent words" (malebolge-test--draft-text)))
      (should (equal "/tmp/prior-project/" (malebolge--state :context))))))

(ert-deftest malebolge-a-switch-detaches-then-attaches-with-the-chosen-target-as-argv ()
  "The switch sends the quit frame, then starts the client with --conversation N."
  (malebolge-test--with-session
    (malebolge-test--with-client-choice
        (malebolge-test--topic-replies
         (cons '("--list" "--topic" "work")
               '(:stdout "9\twork\tfaux/faux-1\n7\twork\tfaux/faux-1\n" :stderr "")))
        (malebolge-test--chooser-answers "choose a conversation"
                                         "7\twork\tfaux/faux-1")
      (let (quit-before-attach started)
        (malebolge-test--with-fast-detach
          (cl-letf (((symbol-function 'malebolge--start-client)
                     (lambda (buffer arguments)
                       (setq quit-before-attach (malebolge-test--capture-bytes)
                             started arguments)
                       (with-current-buffer buffer
                         (cons (malebolge-test--make-fake t) nil)))))
            (malebolge-attach '(4))))
        (should (equal '("--conversation" "7" "--emacs-v1") started))
        (should (string-match-p "\"quit\"" (or quit-before-attach "")))))))

(ert-deftest malebolge-a-switch-leaves-the-transcript-empty-when-the-second-attach-fails ()
  "A failed second attach reports and leaves the transcript empty, never root."
  (malebolge-test--with-session
    (malebolge-test--with-client-choice
        (malebolge-test--topic-replies)
        (malebolge-test--chooser-answers "open the latest conversation")
      (malebolge-test--feed "old conversation\n")
      (malebolge-test--with-fast-detach
        (cl-letf (((symbol-function 'malebolge--start-client)
                   (lambda (&rest _)
                     (signal 'error '("no conversation 7")))))
          (let ((failure (should-error (malebolge-attach '(4)) :type 'user-error)))
            (should (string-match-p "no conversation 7"
                                    (error-message-string failure))))))
      (should (equal "" (with-current-buffer transcript (buffer-string))))
      (should-not (process-live-p (get-buffer-process transcript))))))

(ert-deftest malebolge-a-failed-topics-call-aborts-the-attach-before-any-prompt ()
  "A `--topics' that exits non-zero aborts the attach.
The client's own message is signalled, nothing is prompted, detached or
attached."
  (malebolge-test--with-session
    (let ((prompted nil))
      (malebolge-test--with-fast-detach
        (cl-letf (((symbol-function 'malebolge--client)
                   (lambda (_args)
                     (signal 'user-error
                             '("malebolge: malebolge-attach --topics failed: \
the daemon predates topics"))))
                  ((symbol-function 'completing-read)
                   (lambda (&rest _) (setq prompted t) "work"))
                  ((symbol-function 'message) #'ignore)
                  ((symbol-function 'redisplay) #'ignore))
          (let ((failure (should-error (malebolge-attach '(4)) :type 'user-error)))
            (should (string-match-p "predates topics"
                                    (error-message-string failure))))))
      (malebolge-test--wait)
      (should-not prompted)
      (should-not (malebolge-test--frames))
      (should (process-live-p (get-buffer-process transcript))))))

(ert-deftest malebolge-attach-without-a-prefix-argument-attaches-to-root-and-never-lists ()
  "No prefix argument: no listing, no prompt, argv is --emacs alone."
  (malebolge-test--with-session
    (delete-process (get-buffer-process transcript))
    (cl-letf (((symbol-function 'malebolge--client)
               (lambda (_args) (error "the plain path must not call the client")))
              ((symbol-function 'completing-read)
               (lambda (&rest _) (error "the plain path must not prompt"))))
      (should (equal '("--emacs-v1")
                     (malebolge-test--started-args (lambda () (malebolge-attach))))))))

;;; Following survives the switch

(ert-deftest malebolge-switch-puts-every-transcript-window-at-point-max ()
  "Both transcript windows, including one scrolled back, end at point-max and follow.
Clearing the transcript clamps every window's point, and comint follows only a
window whose point is at the process mark, so the switch sets each window point."
  (malebolge-test--with-session
    (malebolge-test--with-transcript-frame
      (malebolge-test--feed-lines 200)
      (malebolge-test--redisplay)
      (delete-other-windows)
      (set-window-buffer (selected-window) draft)
      (let* ((draft-window (selected-window))
             (w1 (split-window-below))
             (w2 (split-window-below)))
        (set-window-buffer w1 transcript)
        (set-window-buffer w2 transcript)
        ;; W1 sits at the end; W2 reads older text.  Neither is selected.
        (with-current-buffer transcript
          (set-window-point w1 (point-max))
          (set-window-start w1 (max (point-min) (- (point-max) 4)))
          (set-window-point w2 (point-min))
          (set-window-start w2 (point-min)))
        (select-window draft-window)
        (malebolge-test--redisplay)
        (malebolge-test--with-client-choice
            (malebolge-test--topic-replies)
            (malebolge-test--chooser-answers "open the latest conversation")
          (malebolge-test--with-fast-detach
            (malebolge-test--started-args (lambda () (malebolge-attach '(4)))))
          (malebolge-test--feed-lines 200)
          (malebolge-test--redisplay)
          (let ((end (with-current-buffer transcript (point-max))))
            (should (= end (window-point w1)))
            (should (= end (window-point w2)))
            (should (> (window-start w2) (point-min)))))))))

(ert-deftest malebolge-follow-puts-a-scrolled-back-window-at-point-max ()
  "`malebolge--follow' itself moves a window that was reading older text.
A switch happens to satisfy this through the erase, which clamps every
window to the process mark; the helper makes it independent of that."
  (malebolge-test--with-session
    (malebolge-test--feed-lines 200)
    (malebolge-test--with-transcript-frame
      (delete-other-windows)
      (set-window-buffer (selected-window) draft)
      (let ((draft-window (selected-window))
            (window (split-window-below)))
        (set-window-buffer window transcript)
        (with-current-buffer transcript
          (set-window-point window (point-min))
          (set-window-start window (point-min)))
        (select-window draft-window)
        (malebolge-test--redisplay)
        (malebolge--follow (get-buffer malebolge-buffer-name))
        (should (= (with-current-buffer transcript (point-max))
                   (window-point window)))))))

;;; The bounded wait

(ert-deftest malebolge-await-exit-deletes-a-client-that-will-not-go ()
  "The switch's wait is bounded: a client that ignores the quit is deleted."
  (malebolge-test--with-session
    (let ((malebolge--detach-timeout 0.1)
          (process (get-buffer-process transcript))
          (started (float-time)))
      (malebolge--await-exit process)
      (should-not (process-live-p process))
      (should (< (- (float-time) started) 2)))))

;;; The client itself, without a daemon

(ert-deftest malebolge-client-keeps-stdout-and-stderr-apart ()
  "A client call's lines and its prose arrive in separate streams, never merged."
  (let ((malebolge-attach-command
         '("sh" "-c"
           "printf '9\\twork\\tfaux/faux-1\\n7\\tdefault\\t\\n'; printf 'cut short\\n' >&2")))
    (let ((listing (malebolge--client '("--list"))))
      (should (equal "9\twork\tfaux/faux-1\n7\tdefault\t\n"
                     (plist-get listing :stdout)))
      (should (equal "cut short\n" (plist-get listing :stderr))))))

(ert-deftest malebolge-client-names-the-args-and-the-output-when-it-fails ()
  "A client that exits non-zero is a `user-error' naming its args and its words."
  (let ((malebolge-attach-command '("sh" "-c" "echo refused >&2; exit 3")))
    (let ((failure (should-error (malebolge--client '("--topics")) :type 'user-error)))
      (should (string-match-p "--topics" (error-message-string failure)))
      (should (string-match-p "refused" (error-message-string failure))))))

(ert-deftest malebolge-client-gives-up-when-the-daemon-never-answers ()
  "A client call is bounded, so a daemon that never replies cannot freeze Emacs.
The timeout says the outcome is unknown and names the args: no retry."
  ;; `sh -c' ignores the "extra argument --list", so this process really does hang.
  (let ((malebolge-attach-command '("sh" "-c" "sleep 30"))
        (malebolge--list-timeout 0.2)
        (started (float-time)))
    (let ((failure (should-error (malebolge--client '("--list")) :type 'user-error)))
      (should (string-match-p "unknown" (error-message-string failure)))
      (should (string-match-p "--list" (error-message-string failure))))
    (should (< (- (float-time) started) 5))))

;;; Setting a topic's model

(defun malebolge-test--set-topic-answers (write)
  "The client replies a set-topic call needs, and WRITE, the one it should make.
WRITE is the argv the command must end with; the store holds `default' and
`work', the catalogue two refs."
  (list (cons '("--topics")
              '(:stdout "default\t\t\t\nwork\t/tmp/work\t\t\n" :stderr ""))
        (cons '("--models") '(:stdout "faux/faux\nfaux/faux-2\n" :stderr ""))
        (cons write '(:stdout "work\t/tmp/work\t\tfaux/faux-2\n" :stderr ""))))

(ert-deftest malebolge-set-topic-model-writes-the-chosen-ref ()
  "The topic prompt leaves `default' out; the model prompt adds `none'.
Choosing a ref writes --set-topic NAME --model REF and says so."
  (malebolge-test--with-client-choice
      (malebolge-test--set-topic-answers
       '("--set-topic" "work" "--model" "faux/faux-2"))
      '(("Topic" . "work") ("Model for work" . "faux/faux-2"))
    (call-interactively #'malebolge-set-topic-model)
    (let ((topic-ask (malebolge-test--offer "Topic: ")))
      (should topic-ask)
      (should (equal '("work") (plist-get topic-ask :collection))))
    (let ((model-ask (malebolge-test--offer "Model")))
      (should model-ask)
      (should (equal '("faux/faux" "faux/faux-2" "none")
                     (plist-get model-ask :collection))))
    (should (equal '("--set-topic" "work" "--model" "faux/faux-2")
                   (car malebolge-test--client-calls)))
    (should (cl-some (lambda (message)
                       (and (string-match-p "work" message)
                            (string-match-p "faux/faux-2" message)))
                     malebolge-test--messages))))

(ert-deftest malebolge-set-topic-model-clears-the-model-with-none ()
  "Choosing `none' writes --no-model and says new conversations take the default."
  (malebolge-test--with-client-choice
      (malebolge-test--set-topic-answers '("--set-topic" "work" "--no-model"))
      '(("Topic" . "work") ("Model for work" . "none"))
    (call-interactively #'malebolge-set-topic-model)
    (should (equal '("--set-topic" "work" "--no-model")
                   (car malebolge-test--client-calls)))
    (should (cl-some (lambda (message)
                       (and (string-match-p "work" message)
                            (string-match-p "daemon default model" message)))
                     malebolge-test--messages))))

(ert-deftest malebolge-set-topic-model-reports-the-clients-refusal ()
  "A refused write is `malebolge--client's `user-error', naming its words."
  (let ((malebolge-attach-command
         '("sh" "-c"
           "case \"$*\" in *set-topic*) echo 'unknown model x' >&2; exit 1;; \
*--topics*) printf 'default\\t\\t\\t\\nwork\\t\\t\\t\\n';; \
*) printf 'x/y\\n';; esac"
           "sh")))
    (malebolge-test--with-prompts
        '(("Topic" . "work") ("Model for work" . "x/y"))
      (let ((failure (should-error (call-interactively #'malebolge-set-topic-model)
                                   :type 'user-error)))
        (should (string-match-p "unknown model x"
                                (error-message-string failure)))))))


;;; SL-013 PHASE-06 half A: the negotiated `--emacs-v1' record channel

(defun malebolge-test--record (record)
  "Deliver RECORD, one framed record, to the attachment's process filter."
  (let ((line (concat (json-serialize record) "\n")))
    (malebolge-test--deliver (get-buffer malebolge-buffer-name) line)))

(defun malebolge-test--queue-text ()
  "The queue buffer's text, or nil when it does not exist."
  (let ((buffer (get-buffer malebolge-queue-buffer-name)))
    (and (buffer-live-p buffer) (with-current-buffer buffer (buffer-string)))))

(defun malebolge-test--attach-raw ()
  "Attach to a fake process and leave the attachment in its startup phase."
  (let ((malebolge-attach-command (list "true")))
    (cl-letf (((symbol-function 'malebolge--start-client)
               (lambda (buffer _arguments)
                 (with-current-buffer buffer
                   (cons (malebolge-test--make-fake) nil)))))
      (malebolge-attach))))

(defun malebolge-test--queue-record (revision rows &optional conversation state)
  "A queue record for CONVERSATION at REVISION carrying ROWS.
STATE defaults to \"ok\"."
  (list :type "queue"
        :profile "room"
        :conversation (or conversation 4)
        :revision revision
        :state (or state "ok")
        :rows (apply #'vector rows)
        :truncated :false))

(defun malebolge-test--queue-row (submission mode actor text &optional truncated)
  "One queue row for SUBMISSION, MODE and ACTOR, showing TEXT."
  (list :submission submission :mode mode :actor actor :text text
        :textTruncated (if truncated t :false)))

(defun malebolge-test--outcome (type request-id status revision &optional conversation)
  "An admission or settlement record of TYPE for REQUEST-ID and STATUS."
  (list :type type
        :profile "room"
        :conversation (or conversation 4)
        :requestId request-id
        :status status
        :revision revision))

(defun malebolge-test--sent-request-id ()
  "The request id the first captured input frame carried."
  (let ((frame (car (malebolge-test--frame-values))))
    (alist-get 'requestId frame)))

(ert-deftest malebolge-launch-asks-for-the-framed-output-channel ()
  "Every attachment asks the client for `--emacs-v1', the framed records."
  (should (equal '("--emacs-v1") (malebolge--attach-arguments nil)))
  (should (equal '("--new" "--emacs-v1") (malebolge--attach-arguments "new")))
  (should (equal '("--conversation" "7" "--emacs-v1")
                 (malebolge--attach-arguments "7"))))

(ert-deftest malebolge-hello-makes-the-channel-ready ()
  "A valid hello record starts the framed channel and prints nothing."
  (malebolge-test--with-session
    (should (eq 'ready (malebolge--state :phase)))
    (should (equal "" (with-current-buffer transcript (buffer-string))))))

(ert-deftest malebolge-legacy-executable-is-an-explicit-startup-failure ()
  "An executable that prints usage instead of hello is reported, draft kept."
  (unwind-protect
      (progn
        (malebolge-test--attach-raw)
        (malebolge-test--insert-draft "keep me")
        (malebolge-test--deliver (get-buffer malebolge-buffer-name)
                                 "usage: malebolge-attach [--list]\n")
        (should (eq 'failed (malebolge--state :phase)))
        (let ((text (with-current-buffer (get-buffer malebolge-buffer-name)
                      (buffer-string))))
          (should (string-match-p "did not start the framed protocol" text))
          (should (string-match-p "--emacs-v1" text))
          (should (string-match-p "usage: malebolge-attach" text)))
        (should (equal "keep me" (malebolge-test--draft-text)))
        (should (string-match-p "was not a hello" malebolge--last-report)))
    (malebolge-test--reset)))

(ert-deftest malebolge-stderr-is-captured-apart-from-the-record-channel ()
  "A client's standard error is never parsed as a record.
A real child writes a record-shaped line on its standard error and then
blocks on stdin: standard output's hello alone makes the channel ready,
the transcript stays empty, and the line is kept as diagnostics."
  (unwind-protect
      (progn
        (malebolge-test--reset)
        (let ((malebolge-attach-command
               (list "sh" "-c"
                     "printf '[status] connected\\n' >&2; exec cat")))
          (malebolge-attach))
        (let ((transcript (get-buffer malebolge-buffer-name)))
          (malebolge-test--deliver transcript (concat malebolge-test--hello "\n"))
          (let ((deadline (+ (float-time) 5)))
            (while (and (not (string-match-p "connected"
                                             (malebolge--stderr-text)))
                        (< (float-time) deadline))
              (accept-process-output nil 0.05)))
          (should (eq 'ready (malebolge--state :phase)))
          (should (string-match-p "connected" (malebolge--stderr-text)))
          (should (equal "" (with-current-buffer transcript (buffer-string))))))
    (malebolge-test--reset)))

(ert-deftest malebolge-startup-failure-shows-the-clients-stderr ()
  "The executable-skew case of smoke check 9, with the streams apart.
Usage on standard error and no hello is reported with that text, and the
draft is kept."
  (unwind-protect
      (progn
        (malebolge-test--reset)
        (let ((malebolge-attach-command
               (list "sh" "-c"
                     "printf 'usage: malebolge-attach [--emacs]\\n' >&2; exit 2")))
          (with-current-buffer (get-buffer-create malebolge-draft-buffer-name)
            (insert "keep me"))
          (malebolge-attach)
          (let ((deadline (+ (float-time) 5)))
            (while (and (not (eq 'failed (malebolge--state :phase)))
                        (< (float-time) deadline))
              (accept-process-output nil 0.05)))
          (should (eq 'failed (malebolge--state :phase)))
          (let ((text (with-current-buffer (get-buffer malebolge-buffer-name)
                        (buffer-string))))
            (should (string-match-p "did not start the framed protocol" text))
            (should (string-match-p "usage: malebolge-attach" text)))
          (should (equal "keep me" (malebolge-test--draft-text)))))
    (malebolge-test--reset)))

(ert-deftest malebolge-a-stop-shows-stderr-as-the-clients-words ()
  "After hello, standard error is still shown, attributed to the client.
A client that refuses the daemon's capability leaves one line on stderr;
the transcript says who said it, so it is not read as daemon text."
  (unwind-protect
      (progn
        (malebolge-test--reset)
        (let ((malebolge-attach-command
               (list "sh" "-c"
                     (concat "printf '{\"type\":\"hello\",\"mode\":"
                             "\"emacs-v1\",\"protocol\":\"sl013-v1\"}\\n'; "
                             "printf 'the daemon is too old for sl013-v1\\n' >&2; "
                             "sleep 0.2; exit 1"))))
          (malebolge-attach)
          (let ((deadline (+ (float-time) 5)))
            (while (and (not (eq 'failed (malebolge--state :phase)))
                        (< (float-time) deadline))
              (accept-process-output nil 0.05)))
          (let ((text (with-current-buffer (get-buffer malebolge-buffer-name)
                        (buffer-string))))
            (should (string-match-p "the client said:" text))
            (should (string-match-p "too old for sl013-v1" text)))))
    (malebolge-test--reset)))

(ert-deftest malebolge-missing-hello-times-out ()
  "No hello before the startup timeout stops the attachment."
  (unwind-protect
      (progn
        (malebolge-test--attach-raw)
        (malebolge-test--insert-draft "still mine")
        (malebolge--startup-expired (malebolge--state :process)
                                    (malebolge--state :generation))
        (should (eq 'failed (malebolge--state :phase)))
        (should (string-match-p "did not start the framed protocol"
                                (with-current-buffer (get-buffer
                                                      malebolge-buffer-name)
                                  (buffer-string))))
        (should (equal "still mine" (malebolge-test--draft-text))))
    (malebolge-test--reset)))

(ert-deftest malebolge-invalid-first-record-stops-the-attachment ()
  "A first record that is not the hello is a startup failure, not text.
Its payload may appear quoted among the client's own diagnostics, but it
is never applied: no transcript line is the text the record carried."
  (unwind-protect
      (progn
        (malebolge-test--attach-raw)
        (malebolge-test--deliver (get-buffer malebolge-buffer-name)
                                 "{\"type\":\"text\",\"text\":\"hi\"}\n")
        (should (eq 'failed (malebolge--state :phase)))
        (let ((text (with-current-buffer (get-buffer malebolge-buffer-name)
                      (buffer-string))))
          (should-not (string-match-p "^hi$" text))
          (should (string-match-p "did not start the framed protocol" text))
          (should (string-match-p "the client said:" text)))
        (should (string-match-p "Queue unavailable" (malebolge-test--queue-text))))
    (malebolge-test--reset)))

(ert-deftest malebolge-startup-output-is-bounded ()
  "Startup output past the record bound is a startup failure."
  (unwind-protect
      (progn
        (malebolge-test--attach-raw)
        (malebolge-test--deliver (get-buffer malebolge-buffer-name)
                                 (make-string 140000 ?x))
        (should (eq 'failed (malebolge--state :phase))))
    (malebolge-test--reset)))

(ert-deftest malebolge-text-records-are-reassembled-and-never-raw ()
  "A text record split across chunks reaches the transcript as text."
  (malebolge-test--with-session
    (malebolge-test--deliver transcript "{\"type\":\"te")
    (malebolge-test--deliver transcript "xt\",\"text\":\"hello\\nthere\\n\"}\n")
    (let ((text (with-current-buffer transcript (buffer-string))))
      (should (string-match-p "hello" text))
      (should (string-match-p "there" text))
      (should-not (string-match-p "\"type\"" text)))
    (should (eq 'ready (malebolge--state :phase)))))

(ert-deftest malebolge-invalid-record-stops-the-attachment-and-keeps-copies ()
  "A malformed record stops the attachment, marks outcomes unknown, keeps text."
  (malebolge-test--with-session
    (malebolge-test--insert-draft "unanswered words")
    (malebolge-test--submit)
    (malebolge-test--wait)
    (malebolge-test--deliver transcript "this is not a record\n")
    (should (eq 'failed (malebolge--state :phase)))
    (should (equal "unknown" (plist-get (car (malebolge--state :pending)) :status)))
    (should (equal "unanswered words" (malebolge-test--draft-text)))
    (should (string-match-p "Queue unavailable" (malebolge-test--queue-text)))
    (should (string-match-p "attachment stopped"
                            (with-current-buffer transcript (buffer-string))))))

(ert-deftest malebolge-oversize-record-stops-the-attachment ()
  "A record past the bounded size is malformed, never a bigger record."
  (malebolge-test--with-session
    (malebolge-test--deliver transcript (make-string 140000 ?y))
    (should (eq 'failed (malebolge--state :phase)))
    (should (string-match-p "record size"
                            (with-current-buffer transcript (buffer-string))))))

(ert-deftest malebolge-incomplete-final-record-at-eof-is-an-error ()
  "A partial record when the client exits is an error, not a text fragment."
  (malebolge-test--with-session
    (malebolge-test--deliver transcript "{\"type\":\"text\",\"text\":\"cut")
    (delete-process (get-buffer-process transcript))
    (malebolge-test--wait)
    (should (eq 'failed (malebolge--state :phase)))
    (should (string-match-p "incomplete final record"
                            (with-current-buffer transcript (buffer-string))))))

(ert-deftest malebolge-clean-exit-ends-the-attachment-and-says-so ()
  "A client that exits between records ends quietly, with the queue unavailable."
  (malebolge-test--with-session
    (malebolge-test--deliver transcript "{\"type\":\"text\",\"text\":\"bye\"}\n")
    (delete-process (get-buffer-process transcript))
    (malebolge-test--wait)
    (should (eq 'failed (malebolge--state :phase)))
    (should (string-match-p "the attachment ended" malebolge--last-report))
    (should (string-match-p "Queue unavailable" (malebolge-test--queue-text)))
    ;; No status line: an ended attachment adds no words of its own.
    (should-not (string-match-p "\\[status\\]"
                                (with-current-buffer transcript (buffer-string))))))

(ert-deftest malebolge-submit-keeps-the-draft-until-a-queued-acknowledgement ()
  "A matching queued acknowledgement clears an unchanged draft."
  (malebolge-test--with-session
    (malebolge-test--insert-draft "hello daemon")
    (malebolge-test--submit)
    (malebolge-test--wait)
    (should (equal "hello daemon" (malebolge-test--draft-text)))
    (let ((request-id (malebolge-test--sent-request-id)))
      (malebolge-test--record (malebolge-test--outcome "admission" request-id
                                                       "queued" 1))
      (should (equal "" (malebolge-test--draft-text)))
      (should (string-match-p "queued" malebolge--last-report))
      (should (plist-get (car (malebolge--state :pending)) :cleared))
      (should (equal "room" (plist-get (car (malebolge--state :pending)) :profile)))
      (should (equal 4 (plist-get (car (malebolge--state :pending)) :conversation))))))

(ert-deftest malebolge-changed-draft-is-kept-and-the-snapshot-is-reported ()
  "A newer draft is never cleared; the earlier snapshot is reported admitted."
  (malebolge-test--with-session
    (malebolge-test--insert-draft "first words")
    (malebolge-test--submit)
    (malebolge-test--wait)
    (malebolge-test--insert-draft "first words and more")
    (malebolge-test--record (malebolge-test--outcome "settlement"
                                                     (malebolge-test--sent-request-id)
                                                     "placed" 2))
    (should (equal "first words and more" (malebolge-test--draft-text)))
    (should (string-match-p "newer draft text is kept" malebolge--last-report))
    (should (equal "first words"
                   (plist-get (car (malebolge--state :pending)) :retained)))))

(ert-deftest malebolge-refused-submission-keeps-the-draft ()
  "A refusal keeps every character and never resubmits."
  (malebolge-test--with-session
    (malebolge-test--insert-draft "refused words")
    (malebolge-test--submit)
    (malebolge-test--wait)
    (malebolge-test--record (malebolge-test--outcome "admission"
                                                     (malebolge-test--sent-request-id)
                                                     "refused" 1))
    (should (equal "refused words" (malebolge-test--draft-text)))
    (should (string-match-p "refused" malebolge--last-report))
    (should (= 1 (length (malebolge-test--frames))))))

(ert-deftest malebolge-untracked-outcomes-are-ignored ()
  "An admission for a request this attachment never sent changes nothing."
  (malebolge-test--with-session
    (malebolge-test--insert-draft "mine")
    (malebolge-test--record (malebolge-test--outcome "admission" "deadbeef" "queued" 1))
    (should (equal "mine" (malebolge-test--draft-text)))
    (should-not malebolge--last-report)))

(ert-deftest malebolge-identical-resend-reuses-the-request-id ()
  "Resending the same exact snapshot reuses its request id."
  (malebolge-test--with-session
    (malebolge-test--insert-draft "the same words")
    (malebolge-test--submit)
    (malebolge-test--wait)
    (malebolge-test--submit)
    (malebolge-test--wait)
    (let ((ids (mapcar (lambda (frame) (alist-get 'requestId frame))
                       (malebolge-test--frame-values))))
      (should (= 2 (length ids)))
      (should (equal (car ids) (cadr ids))))))

(ert-deftest malebolge-changed-text-needs-a-fresh-request-id ()
  "A changed payload is a new submission with its own id."
  (malebolge-test--with-session
    (malebolge-test--insert-draft "one")
    (malebolge-test--submit)
    (malebolge-test--wait)
    (malebolge-test--record (malebolge-test--outcome "admission"
                                                     (malebolge-test--sent-request-id)
                                                     "queued" 1))
    (malebolge-test--insert-draft "two")
    (malebolge-test--submit)
    (malebolge-test--wait)
    (let ((ids (mapcar (lambda (frame) (alist-get 'requestId frame))
                       (malebolge-test--frame-values))))
      (should (= 2 (length ids)))
      (should-not (equal (car ids) (cadr ids))))))

(ert-deftest malebolge-a-second-submission-waits-for-the-first-acknowledgement ()
  "One pending operator submission at a time."
  (malebolge-test--with-session
    (malebolge-test--insert-draft "one")
    (malebolge-test--submit)
    (malebolge-test--wait)
    (malebolge-test--insert-draft "two")
    (should-error (malebolge-test--submit) :type 'user-error)
    (malebolge-test--wait)
    (should (= 1 (length (malebolge-test--frames))))))

(ert-deftest malebolge-resend-to-another-conversation-is-refused ()
  "A retained submission is not replayed onto a different conversation."
  (malebolge-test--with-session
    (malebolge-test--insert-draft "hello")
    (malebolge-test--submit)
    (malebolge-test--wait)
    (malebolge-test--record (malebolge-test--outcome "admission"
                                                     (malebolge-test--sent-request-id)
                                                     "queued" 1))
    ;; What a reattachment to another conversation looks like: a new
    ;; generation whose first record binds a different target.
    (malebolge--set-state :generation (1+ (malebolge--state :generation)))
    (malebolge--set-state :revision nil)
    (malebolge--set-state :target nil)
    (malebolge-test--record (malebolge-test--queue-record 1 nil 9))
    (malebolge-test--insert-draft "hello")
    (let ((failure (should-error (malebolge-test--submit) :type 'user-error)))
      (should (string-match-p "belongs to" (error-message-string failure))))
    (malebolge-test--wait)
    (should (= 1 (length (malebolge-test--frames))))
    (should (equal "hello" (malebolge-test--draft-text)))))

(ert-deftest malebolge-request-id-is-nonce-and-payload-digest ()
  "The id is 32 hex digits, a period, and the payload's SHA-256.
The vectors pin the encoding: absent and null differ, and a path is
`S' followed by itself, so a path that begins with a marker stays
unambiguous under the length prefix."
  (let ((id (malebolge--request-id "hi" "followUp" 'absent)))
    (should (string-match-p "\\`[0-9a-f]\\{32\\}\\.[0-9a-f]\\{64\\}\\'" id))
    (should (equal "11f86fb58b6a4beadd97fa9ac24ab9ffa5b3f74434cc65bbf6ca2a6266e7abe8"
                   (malebolge--digest "hi" "followUp" 'absent)))
    (should (equal "3ed1676c82831a799c955875f41e0831a975228c6fde548a35976126aec8c8cf"
                   (malebolge--digest "\u00e9" "steer" "chair")))
    (should (equal "adf436deb913ed6bebe4a86e335e1b05d8e82e87cddb760a2013784240d73a21"
                   (malebolge--digest "hi" "followUp" 'null)))
    ;; A path whose first character is a marker is still a path.
    (should (equal "a641fb3a2dad4c310fd9bb6b66ffa44657bb873711b335ff35da9dc13f1f1596"
                   (malebolge--digest "hi" "steer" "S")))
    (should (equal "f7fa47c0431702c04369bcbb970493499a3ff5cab946f2a2f101d29f6071fa2f"
                   (malebolge--digest "hi" "steer" "N")))
    (should (equal "926d9a4a5705af26a0b4450230cfdce744ecd8c63d2595765b0bc31c9709edf5"
                   (malebolge--digest "hi" "steer" "/tmp/a b/")))
    (should (equal "60551e39c634062c13d04d0835c4f82f39c2b07e4dbe600d72466f530938253a"
                   (malebolge--digest "\u00e9" "steer" 'absent)))
    (should-not (equal (malebolge--digest "hi" "followUp" 'absent)
                       (malebolge--digest "hi" "followUp" 'null)))
    (should-not (equal (malebolge--digest "hi" "steer" 'absent)
                       (malebolge--digest "hi" "followUp" 'absent)))))

(ert-deftest malebolge-queue-frame-replaces-and-labels-its-rows ()
  "Each newer queue record replaces the list and explains a steer."
  (malebolge-test--with-session
    (malebolge-test--record
     (malebolge-test--queue-record
      1 (list (malebolge-test--queue-row 7 "steer" "user" "waiting words")
              (malebolge-test--queue-row 8 "followUp" "thread" "later words"))))
    (let ((text (malebolge-test--queue-text)))
      (should (string-match-p "room conversation 4" text))
      (should (string-match-p "revision 1" text))
      (should (string-match-p "7\tsteer (waits for a boundary)\tuser" text))
      (should (string-match-p "8\tfollow-up\tthread" text)))
    (malebolge-test--record
     (malebolge-test--queue-record 2 (list (malebolge-test--queue-row
                                            8 "followUp" "thread" "later words"))))
    (let ((text (malebolge-test--queue-text)))
      (should (string-match-p "revision 2" text))
      (should (string-match-p "later words" text))
      (should-not (string-match-p "waiting words" text)))))

(ert-deftest malebolge-stale-queue-revision-is-ignored ()
  "A record at or below the applied revision never rewrites the list."
  (malebolge-test--with-session
    (malebolge-test--record
     (malebolge-test--queue-record 5 (list (malebolge-test--queue-row
                                            7 "steer" "user" "newest"))))
    (malebolge-test--record
     (malebolge-test--queue-record 4 (list (malebolge-test--queue-row
                                            6 "steer" "user" "older"))))
    (let ((text (malebolge-test--queue-text)))
      (should (string-match-p "newest" text))
      (should-not (string-match-p "older" text)))))

(ert-deftest malebolge-queue-for-another-conversation-is-ignored ()
  "The view stays scoped to the conversation this attachment bound."
  (malebolge-test--with-session
    (malebolge-test--record
     (malebolge-test--queue-record 1 (list (malebolge-test--queue-row
                                            7 "steer" "user" "ours")) 4))
    (malebolge-test--record
     (malebolge-test--queue-record 2 (list (malebolge-test--queue-row
                                            9 "steer" "user" "theirs")) 5))
    (let ((text (malebolge-test--queue-text)))
      (should (string-match-p "ours" text))
      (should-not (string-match-p "theirs" text))
      (should (equal 1 (malebolge--state :revision))))))

(ert-deftest malebolge-unavailable-queue-is-not-an-empty-queue ()
  "An unreadable queue says so instead of showing a stale or empty list."
  (malebolge-test--with-session
    (malebolge-test--record
     (malebolge-test--queue-record 1 (list (malebolge-test--queue-row
                                            7 "steer" "user" "stale"))))
    (malebolge-test--record (malebolge-test--queue-record 2 nil 4 "unavailable"))
    (let ((text (malebolge-test--queue-text)))
      (should (string-match-p "Queue unavailable" text))
      (should-not (string-match-p "stale" text))
      (should-not (string-match-p "nothing is queued" text)))))

(ert-deftest malebolge-reattach-clears-the-queue-view ()
  "A new attachment starts unavailable rather than showing the old list."
  (malebolge-test--with-session
    (malebolge-test--record
     (malebolge-test--queue-record 1 (list (malebolge-test--queue-row
                                            7 "steer" "user" "old queue"))))
    (delete-process (get-buffer-process transcript))
    (unwind-protect
        (progn
          (malebolge-test--attach-raw)
          (let ((text (malebolge-test--queue-text)))
            (should (string-match-p "Queue unavailable" text))
            (should-not (string-match-p "old queue" text)))
          (should-not (malebolge--state :revision)))
      (malebolge-test--reset))))

(ert-deftest malebolge-hostile-queue-text-is-escaped-not-parsed ()
  "Controls are escaped, envelopes stay data and truncation is shown."
  (malebolge-test--with-session
    (let ((record (malebolge-test--queue-record
                   1 (list (malebolge-test--queue-row
                            7 "steer" "wake"
                            "bell\u0007 and\nbreak\tand {\"type\":\"admission\"}"
                            t))
                   4)))
      (malebolge-test--record (plist-put record :truncated t)))
    (let ((text (malebolge-test--queue-text)))
      (should (string-match-p "\\\\x07" text))
      (should (string-match-p "\\\\n" text))
      (should (string-match-p "\\\\t" text))
      (should (string-match-p "\\[text truncated\\]" text))
      (should (string-match-p "daemon truncated the list" text))
      ;; The envelope is shown as the queued text's data, never acted on.
      (should (string-match-p "type" text))
      (should-not (malebolge--state :pending)))))

(ert-deftest malebolge-escape-shows-controls ()
  "Every control character is shown, so no text can act on the display."
  (should (equal "a\\nb\\tc\\x07" (malebolge--escape "a\nb\tc\u0007")))
  (should (equal "plain" (malebolge--escape "plain"))))

(ert-deftest malebolge-outcome-record-for-another-target-is-ignored ()
  "A settlement from another conversation never clears this draft."
  (malebolge-test--with-session
    (malebolge-test--insert-draft "mine")
    (malebolge-test--submit)
    (malebolge-test--wait)
    (malebolge-test--record (malebolge-test--outcome "admission"
                                                     (malebolge-test--sent-request-id)
                                                     "queued" 1))
    (malebolge-test--insert-draft "newer")
    (malebolge-test--record (malebolge-test--outcome "settlement"
                                                     (malebolge-test--sent-request-id)
                                                     "done" 2 9))
    (should (equal "newer" (malebolge-test--draft-text)))))

;;; SL-013 PHASE-06 half B: wire fields, host context, topic actions

(defun malebolge-test--sent-input-frame ()
  "The first captured frame, decoded, as the attach client received it."
  (car (malebolge-test--frame-values)))

(defun malebolge-test--draft-header-text ()
  "The draft's header line as it reads right now."
  (with-current-buffer malebolge-draft-buffer-name
    (malebolge-test--header-line)))

;;; T2: mode and hostContext on the wire

(ert-deftest malebolge-submit-sends-a-steer-with-the-attachments-context ()
  "C-c C-c writes mode steer and the attachment's host path, exactly as held."
  (malebolge-test--with-session
    (malebolge--set-state :context "/tmp/origin/")
    (malebolge-test--insert-draft "steer me")
    (malebolge-test--submit)
    (malebolge-test--wait)
    (let ((frame (malebolge-test--sent-input-frame)))
      (should (equal "input" (alist-get 'type frame)))
      (should (equal "steer" (alist-get 'mode frame)))
      (should (equal "/tmp/origin/" (alist-get 'hostContext frame)))
      (should (equal "steer me" (alist-get 'content frame))))))

(ert-deftest malebolge-follow-up-sends-a-follow-up-with-the-same-context ()
  "C-c C-f writes the same text as mode followUp, with the same context."
  (malebolge-test--with-session
    (malebolge--set-state :context "/tmp/origin/")
    (malebolge-test--insert-draft "follow me")
    (with-current-buffer draft
      (call-interactively #'malebolge-follow-up))
    (malebolge-test--wait)
    (let ((frame (malebolge-test--sent-input-frame)))
      (should (equal "followUp" (alist-get 'mode frame)))
      (should (equal "/tmp/origin/" (alist-get 'hostContext frame)))
      (should (equal "follow me" (alist-get 'content frame))))))

(ert-deftest malebolge-an-absent-context-omits-the-host-context-key ()
  "Absent means this sender supplies no context update, so the key is omitted."
  (malebolge-test--with-session
    (malebolge--set-state :context 'absent)
    (malebolge-test--insert-draft "no context")
    (malebolge-test--submit)
    (malebolge-test--wait)
    (let ((frame (malebolge-test--sent-input-frame)))
      (should (equal "steer" (alist-get 'mode frame)))
      (should-not (assq 'hostContext frame)))))

(ert-deftest malebolge-a-cleared-context-crosses-as-json-null ()
  "A cleared context is the key present and null, never a missing key."
  (malebolge-test--with-session
    (malebolge--set-state :context 'null)
    (malebolge-test--insert-draft "cleared context")
    (malebolge-test--submit)
    (malebolge-test--wait)
    (let ((frame (malebolge-test--sent-input-frame)))
      (should (assq 'hostContext frame))
      (should (eq :null (alist-get 'hostContext frame)))
      (should (string-match-p "\"hostContext\":null"
                              (malebolge-test--capture-bytes))))))

(ert-deftest malebolge-a-mode-change-mints-a-fresh-request-id ()
  "The same text as a follow-up is a different payload with its own id."
  (malebolge-test--with-session
    (malebolge--set-state :context 'absent)
    (malebolge-test--insert-draft "same words")
    (malebolge-test--submit)
    (malebolge-test--wait)
    (malebolge-test--record (malebolge-test--outcome "admission"
                                                     (malebolge-test--sent-request-id)
                                                     "queued" 1))
    (malebolge-test--insert-draft "same words")
    (with-current-buffer draft
      (call-interactively #'malebolge-follow-up))
    (malebolge-test--wait)
    (let* ((frames (malebolge-test--frame-values))
           (first (car frames))
           (second (cadr frames)))
      (should (= 2 (length frames)))
      (should (equal "steer" (alist-get 'mode first)))
      (should (equal "followUp" (alist-get 'mode second)))
      (should-not (equal (alist-get 'requestId first)
                         (alist-get 'requestId second))))))

(ert-deftest malebolge-a-context-change-mints-a-fresh-request-id ()
  "The same text under another host context is a different payload."
  (malebolge-test--with-session
    (malebolge--set-state :context "/tmp/one/")
    (malebolge-test--insert-draft "same words")
    (malebolge-test--submit)
    (malebolge-test--wait)
    (malebolge-test--record (malebolge-test--outcome "admission"
                                                     (malebolge-test--sent-request-id)
                                                     "queued" 1))
    (malebolge--set-state :context "/tmp/two/")
    (malebolge-test--insert-draft "same words")
    (malebolge-test--submit)
    (malebolge-test--wait)
    (let* ((frames (malebolge-test--frame-values))
           (first (car frames))
           (second (cadr frames)))
      (should (= 2 (length frames)))
      (should (equal "/tmp/one/" (alist-get 'hostContext first)))
      (should (equal "/tmp/two/" (alist-get 'hostContext second)))
      (should-not (equal (alist-get 'requestId first)
                         (alist-get 'requestId second))))))

;;; T3: attachment-scoped host context

(ert-deftest malebolge-context-starts-from-the-invoking-buffer ()
  "A new attachment takes the invoking buffer's default-directory verbatim,
trailing slash included, and the draft header shows it."
  (let ((directory (file-name-as-directory
                    (make-temp-file "malebolge-ert-origin" t))))
    (unwind-protect
        (progn
          (malebolge-test--reset)
          (let ((default-directory directory))
            (malebolge-test--attach-raw))
          (should (equal directory (malebolge--state :context)))
          (should (string-match-p (regexp-quote directory)
                                  (malebolge-test--draft-header-text))))
      (delete-directory directory t)
      (malebolge-test--reset))))

(ert-deftest malebolge-a-remote-or-missing-origin-starts-unset ()
  "A remote or missing default-directory starts the context absent.
The draft header says so explicitly rather than showing a stale path."
  (dolist (directory '("/ssh:malebolge-test:/tmp/" "/nonexistent-malebolge-ert/"))
    (unwind-protect
        (progn
          (malebolge-test--reset)
          (let ((default-directory directory))
            (malebolge-test--attach-raw))
          (should (eq 'absent (malebolge--state :context)))
          (should (string-match-p "Host context: none"
                                  (malebolge-test--draft-header-text))))
      (malebolge-test--reset))))

(ert-deftest malebolge-set-context-takes-a-local-directory-and-sends-nothing ()
  "C-c C-d stores the chosen directory, shows it, and writes no frame.
The directory is a real one: a path that is not a local directory is
refused, exactly as the daemon would refuse it."
  (let ((chosen (file-name-as-directory
                 (make-temp-file "malebolge-ert-chosen" t))))
    (unwind-protect
        (malebolge-test--with-session
          (malebolge--set-state :context 'absent)
          (cl-letf (((symbol-function 'read-directory-name)
                     (lambda (&rest _) chosen)))
            (call-interactively #'malebolge-set-context))
          (should (equal chosen (malebolge--state :context)))
          (should (string-match-p (regexp-quote chosen)
                                  (malebolge-test--draft-header-text)))
          (malebolge-test--wait)
          (should (= 0 (length (malebolge-test--frames)))))
      (delete-directory chosen t))))

(ert-deftest malebolge-clearing-the-context-takes-a-prefix-argument ()
  "C-u C-c C-d clears the context without prompting, and the header says so."
  (malebolge-test--with-session
    (malebolge--set-state :context "/tmp/chosen/")
    (let ((current-prefix-arg '(4)))
      (cl-letf (((symbol-function 'read-directory-name)
                 (lambda (&rest _)
                   (error "clearing the context must not prompt"))))
        (call-interactively #'malebolge-set-context)))
    (should (eq 'null (malebolge--state :context)))
    (should (string-match-p "Host context: none (cleared)"
                            (malebolge-test--draft-header-text)))
    (malebolge-test--wait)
    (should (= 0 (length (malebolge-test--frames))))))

(ert-deftest malebolge-set-context-refuses-a-remote-directory ()
  "A remote directory is no host project context; the prior selection stays."
  (malebolge-test--with-session
    (malebolge--set-state :context "/tmp/prior/")
    (cl-letf (((symbol-function 'read-directory-name)
               (lambda (&rest _) "/ssh:host:/srv/")))
      (should-error (call-interactively #'malebolge-set-context)
                    :type 'user-error))
    (should (equal "/tmp/prior/" (malebolge--state :context)))))

(ert-deftest malebolge-the-host-path-bound-counts-utf-8-bytes ()
  "Exactly 4096 UTF-8 bytes crosses; a byte more is refused before sending."
  (malebolge-test--with-session
    ;; 2048 two-byte characters are exactly 4096 bytes.
    (malebolge--set-state :context (make-string 2048 ?\xe9))
    (malebolge-test--insert-draft "at the bound")
    (malebolge-test--submit)
    (malebolge-test--wait)
    (should (= 1 (length (malebolge-test--frames))))
    (should (equal (make-string 2048 ?\xe9)
                   (alist-get 'hostContext (malebolge-test--sent-input-frame))))))

(ert-deftest malebolge-an-over-limit-host-path-is-refused-before-submitting ()
  "One byte past 4096 is refused: nothing sent, the draft kept."
  (malebolge-test--with-session
    (malebolge--set-state :context (concat (make-string 2048 ?\xe9) "x"))
    (malebolge-test--insert-draft "keep me")
    (let ((failure (should-error (malebolge-test--submit) :type 'user-error)))
      (should (string-match-p "4096" (error-message-string failure))))
    (malebolge-test--wait)
    (should (= 0 (length (malebolge-test--frames))))
    (should (equal "keep me" (malebolge-test--draft-text)))))

(ert-deftest malebolge-reattach-takes-the-new-origins-context ()
  "A new attachment replaces the context with its own originating directory."
  (let ((first (file-name-as-directory (make-temp-file "malebolge-ert-first" t)))
        (second (file-name-as-directory (make-temp-file "malebolge-ert-second" t))))
    (unwind-protect
        (progn
          (malebolge-test--reset)
          (let ((default-directory first))
            (malebolge-test--attach-raw))
          (should (equal first (malebolge--state :context)))
          (delete-process (get-buffer-process (get-buffer malebolge-buffer-name)))
          (malebolge-test--wait)
          (let ((default-directory second))
            (malebolge-test--attach-raw))
          (should (equal second (malebolge--state :context)))
          (should (string-match-p (regexp-quote second)
                                  (malebolge-test--draft-header-text))))
      (delete-directory first t)
      (delete-directory second t)
      (malebolge-test--reset))))

;;; T4: topic parsing, annotations and the one write path

(ert-deftest malebolge-topics-parse-every-field-and-absent-trailing-ones ()
  "Each row becomes a plist; an unset field, even a trailing one, is empty."
  (cl-letf (((symbol-function 'malebolge--client)
             (lambda (_args)
               '(:stdout "default\t\t\t\nwork\t/tmp/work\tmail\tfaux/faux-2\nsplit\n"
                 :stderr ""))))
    (should (equal '((:name "default" :directory "" :toolset "" :model "")
                     (:name "work" :directory "/tmp/work" :toolset "mail"
                      :model "faux/faux-2")
                     (:name "split" :directory "" :toolset "" :model ""))
                   (malebolge--topics)))
    (should (equal '("default" "work" "split") (malebolge--topic-names)))))

(ert-deftest malebolge-topic-names-read-the-one-topic-parse ()
  "Naming the topics asks the daemon once and reads the parsed rows."
  (let (calls)
    (cl-letf (((symbol-function 'malebolge--client)
               (lambda (args)
                 (push args calls)
                 '(:stdout "default\t\t\t\nwork\t\t\t\n" :stderr ""))))
      (should (equal '("default" "work") (malebolge--topic-names)))
      (should (equal '(("--topics")) calls)))))

(ert-deftest malebolge-topic-names-are-annotated-through-completion-metadata ()
  "The candidates stay the plain names; metadata carries model and toolset.
Plain completion, Vertico and Marginalia therefore see the same name."
  (malebolge-test--with-session
    (malebolge-test--with-client-choice
        (malebolge-test--topic-replies)
        (malebolge-test--chooser-answers "open the latest conversation")
      (malebolge-test--with-fast-detach
        (malebolge-test--started-args (lambda () (malebolge-attach '(4)))))
      (let* ((ask (malebolge-test--offer "Topic: "))
             (annotate (plist-get (plist-get ask :extra) :annotation-function)))
        (should (equal '("default" "work" "+ create a topic")
                       (plist-get ask :collection)))
        (should (functionp annotate))
        (should (equal "  default model | default toolset"
                       (funcall annotate "default")))
        (should (equal "  faux/faux-2 | mail" (funcall annotate "work")))
        (should (equal "" (funcall annotate "+ create a topic")))))))

(defun malebolge-test--create-answers (name model toolset &optional write)
  "The client replies and prompt answers a topic creation needs.
NAME, MODEL and TOOLSET are what each question answers; WRITE is the
`--set-topic' argv the test expects."
  (list (append (malebolge-test--topic-replies)
                (list (cons '("--models")
                            '(:stdout "faux/faux\nfaux/faux-2\n" :stderr ""))
                      (cons (or write (list "--set-topic" name))
                            '(:stdout "" :stderr ""))))
        (list (cons "Topic: " "+ create a topic")
              (cons "New topic name: " name)
              (cons (format "Model for %s: " name) model)
              (cons (format "Toolset for %s: " name) toolset))))

(ert-deftest malebolge-creating-a-topic-sends-exactly-one-write ()
  "Create asks name, model and toolset, then sends one --set-topic call.
No conversation is created or switched, so the attachment is untouched."
  (malebolge-test--with-session
    (let* ((fixture (malebolge-test--create-answers
                     "gen" "faux/faux-2" "mail"
                     '("--set-topic" "gen" "--model" "faux/faux-2"
                       "--toolset" "mail")))
           (replies (car fixture))
           (answers (cadr fixture)))
      (malebolge-test--with-client-choice replies answers
        (let ((before (malebolge-test--capture-bytes)))
          (malebolge-attach '(4))
          (malebolge-test--wait)
          (let ((writes (cl-remove-if-not
                         (lambda (args) (equal (car args) "--set-topic"))
                         malebolge-test--client-calls)))
            (should (equal 1 (length writes)))
            (should (equal '("--set-topic" "gen" "--model" "faux/faux-2"
                             "--toolset" "mail")
                           (car writes))))
          (should (equal '("interactive" "mail" "default")
                         (plist-get (malebolge-test--offer "Toolset for gen: ")
                                    :collection)))
          (should (equal '("faux/faux" "faux/faux-2" "default")
                         (plist-get (malebolge-test--offer "Model for gen: ")
                                    :collection)))
          (should (equal before (malebolge-test--capture-bytes))))))))

(ert-deftest malebolge-an-unset-create-field-is-left-absent ()
  "Choosing `default' for model and toolset sends a bare --set-topic NAME."
  (let* ((fixture (malebolge-test--create-answers
                   "gen" "default" "default" '("--set-topic" "gen")))
         (replies (car fixture))
         (answers (cadr fixture)))
    (malebolge-test--with-client-choice replies answers
      (should (eq 'none (malebolge--choose-target)))
      (should (member '("--set-topic" "gen") malebolge-test--client-calls)))))

(ert-deftest malebolge-editing-the-model-leaves-the-toolset-absent ()
  "The edit-model action sends one field, and no toolset flag at all."
  (malebolge-test--with-client-choice
      (append (malebolge-test--topic-replies)
              (list (cons '("--models")
                          '(:stdout "faux/faux\nfaux/faux-2\n" :stderr ""))
                    (cons '("--set-topic" "work" "--model" "faux/faux-2")
                          '(:stdout "" :stderr ""))))
      (append (malebolge-test--chooser-answers "edit the model")
              '(("Model for work: " . "faux/faux-2")))
    (should (eq 'none (malebolge--choose-target)))
    (should (member '("--set-topic" "work" "--model" "faux/faux-2")
                    malebolge-test--client-calls))
    (should-not (cl-some (lambda (args) (member "--toolset" args))
                         malebolge-test--client-calls))
    (should-not (cl-some (lambda (args) (member "--no-toolset" args))
                         malebolge-test--client-calls))))

(ert-deftest malebolge-editing-the-toolset-leaves-the-model-absent ()
  "The edit-toolset action sends one field, and no model flag at all."
  (malebolge-test--with-client-choice
      (append (malebolge-test--topic-replies)
              (list (cons '("--set-topic" "work" "--toolset" "mail")
                          '(:stdout "" :stderr ""))))
      (append (malebolge-test--chooser-answers "edit the toolset")
              '(("Toolset for work: " . "mail")))
    (should (eq 'none (malebolge--choose-target)))
    (should (member '("--set-topic" "work" "--toolset" "mail")
                    malebolge-test--client-calls))
    (should-not (cl-some (lambda (args) (member "--model" args))
                         malebolge-test--client-calls))
    (should-not (cl-some (lambda (args) (member "--no-model" args))
                         malebolge-test--client-calls))))

(ert-deftest malebolge-clearing-a-field-sends-only-its-clear-flag ()
  "A clear writes --no-model or --no-toolset, and leaves the other field absent."
  (malebolge-test--with-client-choice
      (append (malebolge-test--topic-replies)
              (list (cons '("--models") '(:stdout "faux/faux\n" :stderr ""))
                    (cons '("--set-topic" "work" "--no-model")
                          '(:stdout "" :stderr ""))
                    (cons '("--set-topic" "work" "--no-toolset")
                          '(:stdout "" :stderr ""))))
      (append (malebolge-test--chooser-answers "edit the model")
              '(("Model for work: " . "none")))
    (should (eq 'none (malebolge--choose-target)))
    (should (member '("--set-topic" "work" "--no-model")
                    malebolge-test--client-calls)))
  (malebolge-test--with-client-choice
      (append (malebolge-test--topic-replies)
              (list (cons '("--set-topic" "work" "--no-toolset")
                          '(:stdout "" :stderr ""))))
      (append (malebolge-test--chooser-answers "edit the toolset")
              '(("Toolset for work: " . "none")))
    (should (eq 'none (malebolge--choose-target)))
    (should (member '("--set-topic" "work" "--no-toolset")
                    malebolge-test--client-calls))))

(ert-deftest malebolge-a-topic-write-timeout-is-unknown-and-never-retried ()
  "A client timeout on the write is reported as unknown, and not retried."
  (malebolge-test--with-prompts
      (append (malebolge-test--chooser-answers "edit the toolset")
              '(("Toolset for work: " . "mail")))
    (let ((calls 0))
      (cl-letf (((symbol-function 'malebolge--client)
                 (lambda (args)
                   (setq calls (1+ calls))
                   (pcase (car args)
                     ("--topics"
                      '(:stdout "default\t\t\t\nwork\t\t\t\n" :stderr ""))
                     ("--set-topic"
                      (user-error "malebolge: malebolge-attach --set-topic \
did not answer in 5.0 seconds; the outcome is unknown"))
                     (_ (error "unexpected client call: %S" args))))))
        (let ((failure (should-error (malebolge--choose-target)
                                     :type 'user-error)))
          (should (string-match-p "unknown" (error-message-string failure))))
        ;; The topics listing and the one write: no retry.
        (should (= 2 calls))))))

(ert-deftest malebolge-a-topic-create-refuses-the-reserved-and-malformed-names ()
  "`default' and a name outside the daemon's rule are refused before a write."
  (cl-letf (((symbol-function 'read-string) (lambda (&rest _) "default")))
    (should-error (malebolge--new-topic-name) :type 'user-error))
  (cl-letf (((symbol-function 'read-string) (lambda (&rest _) "Not A Name")))
    (should-error (malebolge--new-topic-name) :type 'user-error))
  (cl-letf (((symbol-function 'read-string) (lambda (&rest _) "work-2")))
    (should (equal "work-2" (malebolge--new-topic-name)))))

(ert-deftest malebolge-cancelling-the-topic-choice-keeps-the-attachment-and-context ()
  "A cancelled prompt signals quit before anything is detached or written."
  (malebolge-test--with-session
    (malebolge--set-state :context "/tmp/prior/")
    (let ((cancelled nil))
      (condition-case nil
          (cl-letf (((symbol-function 'malebolge--client)
                     (lambda (_args)
                       '(:stdout "default\t\t\t\n" :stderr "")))
                    ((symbol-function 'completing-read)
                     (lambda (&rest _) (signal 'quit nil)))
                    ((symbol-function 'message) #'ignore)
                    ((symbol-function 'redisplay) #'ignore))
            (malebolge-attach '(4)))
        (quit (setq cancelled t)))
      (should cancelled)
      (should (process-live-p (get-buffer-process transcript)))
      (should (equal "/tmp/prior/" (malebolge--state :context)))
      (malebolge-test--wait)
      (should (= 0 (length (malebolge-test--frames)))))))

(ert-deftest malebolge-cancelling-a-topic-create-makes-no-write ()
  "Cancelling the name prompt makes no --set-topic call."
  (let (calls)
    (cl-letf (((symbol-function 'malebolge--client)
               (lambda (args)
                 (push args calls)
                 '(:stdout "default\t\t\t\n" :stderr "")))
              ((symbol-function 'completing-read)
               (lambda (&rest _) "+ create a topic"))
              ((symbol-function 'read-string)
               (lambda (&rest _) (signal 'quit nil)))
              ((symbol-function 'message) #'ignore)
              ((symbol-function 'redisplay) #'ignore))
      (condition-case nil
          (malebolge--choose-target)
        (quit nil)))
    (should (equal '(("--topics")) calls))))

(ert-deftest malebolge-a-topic-named-like-the-create-label-wins ()
  "A listing that carries the label as a name is that topic, not the action.
Creating it again would be refused, so the topic wins and no write happens."
  (malebolge-test--with-session
    (malebolge-test--with-client-choice
        (list (cons '("--topics")
                    '(:stdout "+ create a topic\t/tmp/odd\t\t\n" :stderr "")))
        '(("Topic: " . "+ create a topic")
          ("Action on topic + create a topic: " . "open the latest conversation"))
      (let ((started (malebolge-test--with-fast-detach
                       (malebolge-test--started-args
                        (lambda () (malebolge-attach '(4)))))))
        (should (equal '("--topic" "+ create a topic" "--emacs-v1") started))
        (should-not (cl-some (lambda (args) (equal (car args) "--set-topic"))
                             malebolge-test--client-calls))))))

(ert-deftest malebolge-recover-restores-a-retained-submission-without-sending-it ()
  "Recovery puts the retained snapshot back in the draft and writes nothing."
  (malebolge-test--with-session
    (malebolge-test--insert-draft "retained words")
    (malebolge-test--submit)
    (malebolge-test--wait)
    (malebolge-test--insert-draft "")
    (malebolge-test--with-prompts
        (lambda (_prompt collection) (caar collection))
      (call-interactively #'malebolge-recover))
    (should (equal "retained words" (malebolge-test--draft-text)))
    (malebolge-test--wait)
    (should (= 1 (length (malebolge-test--frames))))))

(provide 'malebolge-ert)
;;; malebolge-ert.el ends here
