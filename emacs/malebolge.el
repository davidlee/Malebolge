;;; malebolge.el --- Attach to SATAN's durable session -*- lexical-binding: t; -*-

;;; Commentary:

;; A comint transcript buffer over `malebolge-attach', the line client of
;; the malebolge daemon.  The daemon owns the session; the transcript only
;; attaches, so killing it detaches and leaves the conversation running.
;;
;; Talking happens in a companion draft buffer (`*malebolge-draft*').  The
;; draft is ordinary editable text: RET inserts a newline, paste keeps every
;; line, and nothing typed there is sent until `C-c C-c' (`malebolge-submit')
;; writes the exact buffer text as one JSON frame to the attach process and
;; clears the draft.  Incoming output appears only in the transcript, and the
;; draft survives the process and reattachment.
;;
;; Keys are named once, in the mode's docstring, which `C-h m' and
;; `C-c C-h' show, with a one-line summary in each buffer's header.  The
;; transcript is read-only for ordinary edits and never submits.
;; Speaker turns are
;; coloured by the turn's label line: `malebolge-user-face' and
;; `malebolge-satan-face'.  A post's header (`[thread] post from 12')
;; opens a turn in `malebolge-thread-face' and a wake's
;; (`[wake] scheduled by 12') in `malebolge-wake-face', so no body keeps
;; the previous speaker's colour.  Lines beginning `[tool]' and
;; `[status]' keep their own faces (`malebolge-tool-face',
;; `malebolge-status-face'); so do `[thread]' lines
;; (`malebolge-thread-face') and a reaped family's
;; (`malebolge-reap-face').  A transcript window whose point is at the
;; end follows new output; scrolled back, it keeps its place until you
;; move to the end again (M->).
;;
;; `malebolge-start' starts satan-mcp (when loaded), the daemon's systemd
;; user unit, and attaches; `malebolge-stop' stops the unit.
;;
;; `M-x malebolge-attach' with a prefix argument asks the daemon for its
;; topics first, each annotated with its model and toolset, plus an action
;; that creates one.  A second prompt then picks the action: open the
;; latest conversation, choose one, create one, or edit the topic's model
;; or toolset.  The reserved `default' topic offers conversation actions
;; only.  The switch is refused while the draft holds unsent text: the
;; draft is shared, so it would otherwise post one conversation's words to
;; another.
;;
;; `M-x malebolge-set-topic-model' picks a topic and sets the model its
;; new conversations are created with.

;;; Code:

(require 'comint)
(require 'json)
;; `special-mode' has no feature: it is defined in preloaded `simple.el', and
;; `(require 'special-mode)' aborts every load of this file.
(require 'subr-x)

(defgroup malebolge nil
  "Attach to SATAN's durable session."
  :group 'comm)

(defcustom malebolge-attach-command
  (list "node" (expand-file-name "~/dev/malebolge/src/attach-main.ts"))
  "Program and arguments that attach a line client to the daemon."
  :type '(repeat string))

(defcustom malebolge-unit "malebolge-room.service"
  "The systemd user unit that runs the daemon."
  :type 'string)

(defface malebolge-tool-face
  '((t :inherit font-lock-function-name-face))
  "Face for transcript lines that report a tool call."
  :group 'malebolge)

(defface malebolge-status-face
  '((t :inherit shadow))
  "Face for dimmer transcript lines that report session status."
  :group 'malebolge)

(defface malebolge-user-face
  '((t :inherit default))
  "Face for the user's turns in the transcript."
  :group 'malebolge)

(defface malebolge-satan-face
  '((t :inherit error :weight normal))
  "Face for SATAN's turns in the transcript."
  :group 'malebolge)

(defface malebolge-thread-face
  '((t :inherit font-lock-constant-face))
  "Face for transcript lines reporting another conversation's thread."
  :group 'malebolge)

(defface malebolge-wake-face
  '((t :inherit malebolge-thread-face))
  "Face for a wake's turn: input SATAN scheduled, like a post."
  :group 'malebolge)

(defface malebolge-reap-face
  '((t :inherit warning))
  "Face for transcript lines reporting a reaped family."
  :group 'malebolge)

(defconst malebolge-buffer-name "*malebolge*")
(defconst malebolge-draft-buffer-name "*malebolge-draft*")
(defconst malebolge-queue-buffer-name "*malebolge-queue*"
  "Buffer that shows the attached conversation's queue.")

(defcustom malebolge-startup-timeout 10.0
  "Seconds to wait for the attach client's bounded `hello' record."
  :type 'number)

(defconst malebolge--record-limit 131073
  "The most bytes one framed record may occupy, newline included.
A queue frame is at most 131072 bytes, so anything larger is not a
record this client can trust.")

(defconst malebolge--stderr-buffer-name " *malebolge-attach-stderr*"
  "Buffer that collects the attach client's standard error.
Leading space: hidden from `list-buffers'.  Nothing here is ever a
record; standard error is diagnostics only.")

(defconst malebolge--digest-prefix "SL013/1\n"
  "The digest's version line, before its three length-prefixed fields.")

(defconst malebolge--admission-statuses
  '("refused" "queued" "placed" "done"
    "unanswered-before-placement" "unanswered-after-placement" "unknown")
  "The statuses an admission or settlement record may report.")

(defvar malebolge--attachment nil
  "The current framed attachment's state as a plist, or nil.
Keys: `:process'; `:phase', one of `starting', `ready' and `failed';
`:startup', the diagnostics buffered before `hello'; `:buffer', the
incomplete record; `:pending', the tracked submissions; `:revision';
`:target', `(PROFILE . CONVERSATION)' once a record names it;
`:generation'; `:stderr', the pipe collecting the client's standard
error or nil; `:context', the attachment's host context, one of the
symbol `absent', the symbol `null' or a path string; and `:timer'.")

(defvar malebolge--last-report nil
  "The last thing this client told the operator about a submission.")

(defconst malebolge--draft-key-summary
  (concat "C-c C-c steer  C-c C-f follow-up  C-c C-d context  C-c C-a abort  "
          "C-c RET compact  C-c C-o orient  C-c C-q quit  C-c C-h help")
  "The draft's controls, on one line: a header line shows ^J for a newline.
The draft omits `C-c C-e', which only the transcript binds.")

(defconst malebolge--transcript-key-summary
  (concat malebolge--draft-key-summary "  C-c C-e draft")
  "The transcript's controls: the draft's, plus the way back to the draft.")

(defvar malebolge-transcript-mode-map (make-sparse-keymap))
(defvar malebolge-draft-mode-map (make-sparse-keymap))

(defun malebolge--init-keymaps ()
  "Populate the mode maps once, sharing the controls between both modes."
  (dolist (map (list malebolge-transcript-mode-map malebolge-draft-mode-map))
    (define-key map (kbd "C-c C-c") #'malebolge-submit)
    (define-key map (kbd "C-c C-f") #'malebolge-follow-up)
    (define-key map (kbd "C-c C-d") #'malebolge-set-context)
    (define-key map (kbd "C-c C-a") #'malebolge-abort)
    (define-key map (kbd "C-c RET") #'malebolge-compact)
    (define-key map (kbd "C-c C-o") #'malebolge-orient)
    (define-key map (kbd "C-c C-q") #'malebolge-quit)
    (define-key map (kbd "C-c C-h") #'malebolge-help))
  (define-key malebolge-transcript-mode-map (kbd "C-c C-e") #'malebolge-draft)
  (define-key malebolge-transcript-mode-map (kbd "RET") #'malebolge-draft)
  ;; comint's EOF and subjob keys would close or kill the attach process.
  ;; `C-c C-d' is no longer among them: it chooses the host context now.
  (dolist (key (list (kbd "C-d") (kbd "C-c C-z") (kbd "C-c C-\\")))
    (define-key malebolge-transcript-mode-map
      (vector 'remap (lookup-key comint-mode-map key))
      #'malebolge--refuse-input)))

(malebolge--init-keymaps)

(defconst malebolge--font-lock-keywords
  '(("^\\[tool\\] .*$" 0 'malebolge-tool-face t)
    ("^\\[status\\] .*$" 0 'malebolge-status-face t)
    ("^\\[thread\\] .*$" 0 'malebolge-thread-face t)
    ;; Last, so a reap's warning wins over the thread face it starts with.
    ("^\\[thread\\] family .* reaped.*$" 0 'malebolge-reap-face t))
  "Font-lock keywords for tool, status, thread and reap lines.")

(defconst malebolge--speaker-labels
  '(("^You:$" . malebolge-user-face)
    ("^Satan\\(?: ([a-z]+)\\)?:$" . malebolge-satan-face)
    ("^\\[thread\\] post from .*$" . malebolge-thread-face)
    ("^\\[wake\\] scheduled by .*$" . malebolge-wake-face))
  "Alist of label REGEXP to the face its turn is shown in.
Each REGEXP matches a whole line: a label is looked up per line.")

(defconst malebolge--speaker-label-regexp
  (mapconcat #'car malebolge--speaker-labels "\\|")
  "Regexp matching any speaker label line.")

(defun malebolge--label-face (line)
  "Return the face speaker label LINE opens, or nil.
Each label REGEXP is matched against LINE as a whole."
  (let (face)
    (dolist (label malebolge--speaker-labels face)
      (when (and (not face) (string-match-p (car label) line))
        (setq face (cdr label))))))

(defun malebolge--face-before (pos)
  "Return the speaker face in force before the line at POS, or nil."
  (save-excursion
    (goto-char (max (point-min) (1- pos)))
    (when (re-search-backward malebolge--speaker-label-regexp nil t)
      (malebolge--label-face (match-string-no-properties 0)))))

(defun malebolge--colour-speakers (start end)
  "Give START to END the speaker face each line falls under."
  (save-excursion
    (with-silent-modifications
      (goto-char start)
      (forward-line 0)
      (let ((face (malebolge--face-before (point))))
        (while (< (point) end)
          (setq face (or (malebolge--label-face
                          (buffer-substring-no-properties (point) (line-end-position)))
                         face))
          (when face
            (put-text-property (point) (line-end-position) 'font-lock-face face))
          (forward-line 1))))))

(defun malebolge--colour-output (_string)
  "Colour the speaker turn in the output chunk just inserted."
  (malebolge--colour-speakers comint-last-output-start (point-max)))

;;;###autoload
(define-derived-mode malebolge-draft-mode text-mode "Malebolge-Draft"
  "Major mode for composing one message to the malebolge daemon.
The buffer is plain text: RET inserts a newline and nothing is sent
until \\[malebolge-submit]."
  ;; The header is dynamic: it reads the attachment's host context now, so
  ;; attach, change and clear are all visible without rewriting the header.
  (setq-local header-line-format '(:eval (malebolge--draft-header)))
  (electric-indent-mode -1))

;;;###autoload
(define-derived-mode malebolge-transcript-mode comint-mode "Malebolge"
  "Major mode for the read-only transcript of an attached session.
Process output arrives here a line at a time; the draft buffer is where
a message is composed, and `M-x malebolge-attach' opens the two
together.  A transcript window whose point is at the end follows new
output, and one scrolled back keeps its place until you go back to the
end (M->).

Keys, in the draft and here alike unless a line says otherwise:
  C-c C-c  submit the whole draft as one steer
  C-c C-f  submit that same draft as a follow-up instead
  C-c C-d  choose the host project directory; C-u C-c C-d clears it
  C-c C-a  abort the run in progress
  C-c RET  compact the transcript, asking for optional instructions
  C-c C-o  orient: re-send SATAN's fresh boot context as an input
  C-c C-q  quit, detaching this client; the daemon and draft stay
  C-c C-h  show the draft workflow and these keys in a help window
  C-c C-e  here only: focus the draft, as RET here does; in the draft
           RET inserts a newline

The transcript takes no input of its own: editing, RET and comint's EOF
and signal keys are refused, so a message goes through the draft.
`M-x malebolge-recover' restores a retained submission's text to the
draft without sending it.  `C-u M-x malebolge-attach' asks the daemon
for its topics, each annotated with its model and toolset and with one
create action, then what to do with the chosen one; creating a topic or
editing its model or toolset writes there and attaches nowhere.

A turn is coloured by its label line, and `[tool]', `[status]',
`[thread]' and a reaped family's lines keep their own faces.  The queue
buffer (`M-x malebolge-queue') shows the attached conversation's queue
as the daemon last reported it, one line per queued input: submission
id, delivery mode, actor, then the text with its controls escaped.
Each newer report replaces the list whole, so a row that disappears is
only no longer queued -- a placement and a withdrawal look alike.

The queue's limits are display bounds, not queue bounds: at most the
first 50 queued inputs, each text cut to 1024 characters and marked
`[text truncated]', a list the daemon cut marked as truncated, and a
queue it could not read shown as unavailable rather than empty.  A
record this client cannot parse stops the attachment, which marks the
queue unavailable and every unresolved submission unknown."
  (setq-local header-line-format 'malebolge--transcript-key-summary)
  (setq-local font-lock-defaults '(malebolge--font-lock-keywords t))
  (setq-local comint-input-sender #'malebolge--refuse-input)
  ;; comint's own following suffices: a window whose point is at the
  ;; process mark follows output; one scrolled back keeps its place.
  (setq-local comint-scroll-to-bottom-on-output nil)
  (add-hook 'comint-output-filter-functions #'malebolge--colour-output nil t)
  (setq buffer-read-only t))

(declare-function satan-mcp-start "satan-mcp")

(defun malebolge--systemctl (verb)
  "Run systemctl --user VERB on `malebolge-unit'; signal on failure."
  (let ((status (call-process "systemctl" nil nil nil "--user" verb malebolge-unit)))
    (unless (eql status 0)
      (user-error "systemctl --user %s %s failed (%s); see journalctl --user -u %s"
                  verb malebolge-unit status malebolge-unit))))

(defun malebolge--live-process ()
  "Return the live attach process backing the transcript, or nil."
  (let ((process (get-buffer-process malebolge-buffer-name)))
    (and (process-live-p process) process)))

(defun malebolge--send-frame (frame &optional mode context)
  "Write FRAME, a plist of JSON keys and values, to the attach process.
MODE, when non-nil, is the delivery mode an operator input carries, and
FRAME then also carries CONTEXT: `absent' omits the key, `null' crosses
as JSON null, and a path string crosses as itself.  Signal
`user-error' when no live process is attached; nothing is sent."
  (let ((process (malebolge--live-process)))
    (unless process
      (user-error "malebolge: not attached to a live session; %s"
                  (if (get-buffer-process malebolge-buffer-name)
                      "the attach process has exited"
                    "run M-x malebolge-attach")))
    (process-send-string
     process
     (concat
      (json-serialize
       (if mode
           (append frame
                   (list :mode mode)
                   (unless (eq context 'absent)
                     (list :hostContext (if (eq context 'null) :null context))))
         frame))
      "\n"))))

(defun malebolge--pop-to-draft ()
  "Create or reuse the draft buffer and show it below the transcript."
  (let ((draft (get-buffer-create malebolge-draft-buffer-name)))
    (with-current-buffer draft
      (unless (derived-mode-p 'malebolge-draft-mode)
        (malebolge-draft-mode)))
    (display-buffer draft
                    '((display-buffer-reuse-window display-buffer-below-selected)
                      (reusable-frames . t)))
    draft))

(defun malebolge--refuse-input (&rest _)
  "Refuse to send comint input: the transcript is for reading only.
Serves as both `comint-input-sender' and the command comint's EOF and
signal keys are remapped to."
  (interactive)
  (user-error "malebolge: the transcript does not accept input; use C-c C-e and C-c C-c"))

;;; Presentation helpers

(defun malebolge--escape (text)
  "Return TEXT with its control characters shown, never interpreted."
  (mapconcat (lambda (char)
               (cond ((= char ?\n) "\\n")
                     ((= char ?\t) "\\t")
                     ((= char ?\r) "\\r")
                     ((or (< char 32) (= char 127)) (format "\\x%02x" char))
                     ((and (> char 126) (< char 160)) (format "\\u%04x" char))
                     (t (char-to-string char))))
             text ""))

(defun malebolge--summary (text)
  "TEXT on one line, escaped and shortened for a prompt."
  (let ((line (malebolge--escape (or text ""))))
    (if (> (length line) 60) (concat (substring line 0 60) "...") line)))

(defun malebolge--report (template &rest args)
  "Tell the operator TEMPLATE formatted with ARGS, and remember it."
  (let ((text (apply #'format template args)))
    (setq malebolge--last-report text)
    (message "malebolge: %s" text)))

(defun malebolge--insert-status (text)
  "Insert TEXT into the transcript as a `[status]' line."
  (let ((buffer (get-buffer malebolge-buffer-name)))
    (when (buffer-live-p buffer)
      (with-current-buffer buffer
        (let ((inhibit-read-only t))
          (goto-char (point-max))
          (insert (format "[status] %s\n" text)))))))

;;; The queue buffer

(defun malebolge--queue-buffer ()
  "The queue buffer, in `special-mode'."
  (let ((buffer (get-buffer-create malebolge-queue-buffer-name)))
    (with-current-buffer buffer
      (unless (derived-mode-p 'special-mode)
        (special-mode)))
    buffer))

(defun malebolge--show-queue-unavailable (reason)
  "Replace the queue buffer with an explicit unavailable notice."
  (with-current-buffer (malebolge--queue-buffer)
    (let ((inhibit-read-only t))
      (erase-buffer)
      (insert (format "Queue unavailable: %s\n" reason)))))

(defun malebolge--mode-label (mode)
  "How a queued input's MODE reads to the operator."
  (if (equal mode "steer")
      "steer (waits for a boundary)"
    "follow-up"))

(defun malebolge--queue-row-line (row)
  "One line showing ROW, its text escaped and its mode explained."
  (format "%d\t%s\t%s\t%s%s\n"
          (alist-get 'submission row)
          (malebolge--mode-label (alist-get 'mode row))
          (alist-get 'actor row)
          (malebolge--escape (alist-get 'text row))
          (if (eq t (alist-get 'textTruncated row)) " [text truncated]" "")))

(defun malebolge--show-queue (record)
  "Replace the queue buffer with RECORD's rows and revision."
  (let ((rows (alist-get 'rows record))
        (target (malebolge--state :target)))
    (with-current-buffer (malebolge--queue-buffer)
      (let ((inhibit-read-only t))
        (erase-buffer)
        (insert (format "Queue for %s conversation %s: revision %d\n"
                        (car target) (cdr target) (alist-get 'revision record)))
        (if (= 0 (length rows))
            (insert "  (nothing is queued in this conversation)\n")
          (dotimes (index (length rows))
            (insert (malebolge--queue-row-line (aref rows index)))))
        (when (eq t (alist-get 'truncated record))
          (insert (concat "  (the daemon truncated the list: older queued "
                          "inputs are not shown)\n")))))))

;;;###autoload
(defun malebolge-queue ()
  "Show the attached conversation's queue, as the daemon last reported it."
  (interactive)
  (pop-to-buffer (malebolge--queue-buffer)))

;;; The attachment's state

(defun malebolge--state (key)
  "The current attachment's KEY, or nil when nothing is attached."
  (plist-get malebolge--attachment key))

(defun malebolge--set-state (key value)
  "Set the current attachment's KEY to VALUE."
  (setq malebolge--attachment (plist-put malebolge--attachment key value)))

(defun malebolge--map-pending (function)
  "Set the tracked submissions to FUNCTION applied to each, in order."
  (malebolge--set-state :pending (mapcar function (malebolge--state :pending))))

(defun malebolge--mark-unresolved-unknown ()
  "Mark every unresolved tracked submission unknown, keeping its text."
  (malebolge--map-pending
   (lambda (entry)
     (if (plist-get entry :resolved)
         entry
       (plist-put entry :status "unknown")))))

;;; The host context

(defconst malebolge--host-context-limit 4096
  "The most UTF-8 bytes a host context path may occupy on the wire.
The daemon validates the same bound; refusing here keeps an oversized
path off the wire and the draft intact.")

(defun malebolge--context ()
  "The current attachment's host context.
One of the symbol `absent', the symbol `null', or a path string: `null'
says the operator cleared it, and is not the same as `absent'."
  (let ((context (malebolge--state :context)))
    (cond ((stringp context) context)
          ((eq context 'null) 'null)
          (t 'absent))))

(defun malebolge--local-directory-p (directory)
  "Whether DIRECTORY is an absolute, existing, local directory.
A remote directory is never suitable: the room's host context is a
local path, and checking it must not open a connection."
  (and (stringp directory)
       (file-name-absolute-p directory)
       (not (file-remote-p directory))
       (file-directory-p directory)))

(defun malebolge--origin-context ()
  "The host context a new attachment starts with.
The invoking buffer's `default-directory' when that is a suitable local
directory, otherwise `absent': a remote or missing directory starts
unset, and the operator can still choose one."
  (if (malebolge--local-directory-p default-directory)
      default-directory
    'absent))

(defun malebolge--context-label ()
  "How the current attachment's host context reads in the draft header."
  (let ((context (malebolge--context)))
    (cond ((stringp context) (concat "Host context: " context))
          ((eq context 'null) "Host context: none (cleared)")
          ((malebolge--state :process) "Host context: none")
          (t "Host context: none (not attached)"))))

(defun malebolge--draft-header ()
  "The draft's header line: the host context, then the draft's controls."
  (concat (malebolge--context-label) "    " malebolge--draft-key-summary))

(defun malebolge--check-context (context)
  "Refuse CONTEXT when its path is past the wire's UTF-8 byte bound."
  (let ((bytes (and (stringp context)
                    (string-bytes (encode-coding-string context 'utf-8)))))
    (when (and bytes (> bytes malebolge--host-context-limit))
      (user-error
       "malebolge: the host path is %d UTF-8 bytes; the limit is %d"
       bytes malebolge--host-context-limit))))

;;;###autoload
(defun malebolge-set-context (&optional clear)
  "Choose the host project directory shown in the draft header.
With a prefix argument CLEAR, forget the current directory instead, so
submissions say there is no host context.  Nothing is sent: the
selection travels with the next submission, and buffer navigation alone
never contacts the daemon."
  (interactive "P")
  (unless malebolge--attachment
    (user-error
     "malebolge: not attached; the host context belongs to an attachment"))
  (if clear
      (malebolge--set-state :context 'null)
    (let* ((current (malebolge--context))
           (start (and (stringp current) current))
           (directory (read-directory-name "Host directory: " start nil t)))
      (unless (malebolge--local-directory-p directory)
        (user-error "malebolge: %s is not a local directory" directory))
      (malebolge--set-state :context directory)))
  (force-mode-line-update t)
  (malebolge--report "%s; it travels with the next submission"
                     (malebolge--context-label)))

;;; Request identity

(defun malebolge--nonce ()
  "Return 32 lowercase hex digits: a fresh 128-bit nonce."
  (apply #'format "%08x%08x%08x%08x"
         (list (random #x100000000) (random #x100000000)
               (random #x100000000) (random #x100000000))))

(defun malebolge--field (text)
  "TEXT as its digest field: its UTF-8 byte length, a colon, then TEXT."
  (concat (number-to-string (string-bytes (encode-coding-string text 'utf-8)))
          ":" text))

(defun malebolge--digest (content mode context)
  "The SHA-256 digest of CONTENT, MODE and CONTEXT, as 64 hex digits.
CONTEXT is the symbol `absent', the symbol `null', or a string path."
  (let ((context-field (cond ((eq context 'absent) "A")
                             ((eq context 'null) "N")
                             (t (concat "S" context)))))
    (secure-hash 'sha256
                 (encode-coding-string
                  (concat malebolge--digest-prefix
                          (malebolge--field content)
                          (malebolge--field mode)
                          (malebolge--field context-field))
                  'utf-8))))

(defun malebolge--request-id (content mode context &optional nonce)
  "The negotiated request id for CONTENT, MODE and CONTEXT.
NONCE, or a fresh one, then a period, and the payload's digest: the id
is stable only for one identical payload, so an explicit resend of a
retained snapshot passes that snapshot's own NONCE to reuse its id."
  (concat (or nonce (malebolge--nonce))
          "."
          (malebolge--digest content mode context)))

;;; Reading framed records

(defun malebolge--json (line)
  "LINE parsed as a JSON object in alist form, or nil when it is not one."
  (condition-case nil
      (let ((value (json-parse-string line :object-type 'alist)))
        (and (listp value) (consp value) value))
    (error nil)))

(defun malebolge--object-p (value)
  "Whether VALUE is a parsed JSON object in alist form."
  (and (consp value) (consp (car value))))

(defun malebolge--count-p (value)
  "Whether VALUE is a positive integer, as every id and revision is."
  (and (integerp value) (> value 0)))

(defun malebolge--optional-count-p (value)
  "Whether VALUE is a positive integer or absent, as a frame's ids are."
  (or (null value) (eq value :null) (malebolge--count-p value)))

(defun malebolge--all-p (predicate values)
  "Whether PREDICATE holds for every element of the vector VALUES."
  (let ((index 0)
        (all t))
    (while (and all (< index (length values)))
      (setq all (funcall predicate (aref values index))
            index (1+ index)))
    all))

(defun malebolge--hello-p (line)
  "Whether LINE is the `--emacs-v1' hello record."
  (let ((record (malebolge--json line)))
    (and record
         (equal "hello" (alist-get 'type record))
         (equal "emacs-v1" (alist-get 'mode record))
         (equal "sl013-v1" (alist-get 'protocol record)))))

(defun malebolge--receive (process chunk)
  "Take CHUNK of attach PROCESS's output: startup diagnostics, then records."
  (when (and malebolge--attachment (eq process (malebolge--state :process)))
    (malebolge--set-state :buffer (concat (malebolge--state :buffer) chunk))
    (if (eq (malebolge--state :phase) 'starting)
        (malebolge--await-hello)
      (malebolge--read-records))))

(defun malebolge--await-hello ()
  "Treat the first complete line as the `hello' record, buffering it all."
  (let ((buffer (malebolge--state :buffer)))
    (if (not (string-match "\n" buffer))
        (when (> (string-bytes buffer) malebolge--record-limit)
          (malebolge--fail-startup "no hello record arrived, only unbounded output"))
      (let ((line (substring buffer 0 (match-beginning 0))))
        (malebolge--set-state :buffer (substring buffer (match-end 0)))
        (malebolge--set-state :startup
                              (concat (malebolge--state :startup)
                                      (malebolge--escape line) "\n"))
        (if (malebolge--hello-p line)
            (progn
              (malebolge--cancel-startup-timer)
              (malebolge--set-state :startup "")
              (malebolge--set-state :phase 'ready)
              (malebolge--read-records))
          (malebolge--fail-startup
           "the first record was not a hello record"))))))

(defun malebolge--read-records ()
  "Apply every complete record buffered, keeping an incomplete tail."
  (let ((more t))
    (while (and more (eq (malebolge--state :phase) 'ready))
      (let ((buffer (malebolge--state :buffer)))
        (if (not (string-match "\n" buffer))
            (progn
              (when (> (string-bytes buffer) malebolge--record-limit)
                (malebolge--set-state :buffer "")
                (malebolge--fail "a record exceeded the bounded record size"))
              (setq more nil))
          (malebolge--set-state :buffer (substring buffer (match-end 0)))
          (malebolge--handle-record (substring buffer 0 (match-beginning 0))))))))

(defun malebolge--handle-record (line)
  "Apply one framed record LINE, or stop the attachment as malformed."
  (let* ((record (malebolge--json line))
         (type (and record (alist-get 'type record))))
    (cond
     ((null record)
      (malebolge--fail "a record was not a JSON object"))
     ((equal type "text") (malebolge--apply-text record))
     ((equal type "queue") (malebolge--apply-queue record))
     ((or (equal type "admission") (equal type "settlement"))
      (malebolge--apply-outcome record))
     (t (malebolge--fail "a record carried an unknown type")))))

(defun malebolge--apply-text (record)
  "Insert RECORD's text through comint's own output filter."
  (let ((text (alist-get 'text record))
        (process (malebolge--state :process))
        (buffer (get-buffer malebolge-buffer-name)))
    (if (not (stringp text))
        (malebolge--fail "a text record carried no text")
      (when (and (buffer-live-p buffer) (process-live-p process))
        (with-current-buffer buffer
          (comint-output-filter process text))))))

(defun malebolge--accepts-p (profile conversation revision)
  "Whether a record for PROFILE and CONVERSATION at REVISION is ours.
The first record binds the target; a record for another conversation
or profile belongs to another attachment and is ignored, and a
revision at or below the applied one is stale."
  (let ((target (malebolge--state :target)))
    (if (and target
             (not (and (equal profile (car target))
                       (equal conversation (cdr target)))))
        nil
      (unless target
        (malebolge--set-state :target (cons profile conversation)))
      (let ((revision-now (malebolge--state :revision)))
        (when (or (null revision-now) (> revision revision-now))
          (malebolge--set-state :revision revision)
          t)))))

(defun malebolge--queue-row-valid-p (row)
  "Whether ROW is a well-formed queue row."
  (and (malebolge--object-p row)
       (malebolge--count-p (alist-get 'submission row))
       (member (alist-get 'mode row) '("steer" "followUp"))
       (member (alist-get 'actor row) '("user" "thread" "wake" "unknown"))
       (stringp (alist-get 'text row))
       (memq (alist-get 'textTruncated row) '(t :false))))

(defun malebolge--queue-valid-p (record)
  "Whether RECORD is a well-formed queue record."
  (let ((rows (alist-get 'rows record)))
    (and (member (alist-get 'profile record) (list "room" "host"))
         (malebolge--count-p (alist-get 'conversation record))
         (malebolge--count-p (alist-get 'revision record))
         (member (alist-get 'state record) '("ok" "unavailable"))
         (vectorp rows)
         (malebolge--all-p #'malebolge--queue-row-valid-p rows)
         (memq (alist-get 'truncated record) '(t :false)))))

(defun malebolge--apply-queue (record)
  "Replace the queue buffer with RECORD's rows when it is newer."
  (if (not (malebolge--queue-valid-p record))
      (malebolge--fail "a queue record was malformed")
    (when (malebolge--accepts-p (alist-get 'profile record)
                                (alist-get 'conversation record)
                                (alist-get 'revision record))
      (if (equal "unavailable" (alist-get 'state record))
          (malebolge--show-queue-unavailable
           "the daemon could not read the conversation's queue")
        (malebolge--show-queue record)))))

(defun malebolge--outcome-valid-p (record)
  "Whether RECORD is a well-formed admission or settlement record."
  (let ((reason (alist-get 'reason record))
        (truncated (alist-get 'reasonTruncated record)))
    (and (member (alist-get 'profile record) (list "room" "host"))
         (malebolge--count-p (alist-get 'conversation record))
         (malebolge--count-p (alist-get 'revision record))
         (stringp (alist-get 'requestId record))
         (member (alist-get 'status record) malebolge--admission-statuses)
         (malebolge--optional-count-p (alist-get 'submission record))
         (malebolge--optional-count-p (alist-get 'entry record))
         (or (null reason) (eq reason :null) (stringp reason))
         (or (null truncated) (memq truncated '(t :false :null))))))

(defun malebolge--reason-suffix (record)
  "RECORD's escaped reason as a suffix for a report, or an empty string."
  (let ((reason (alist-get 'reason record)))
    (if (stringp reason)
        (format " (%s%s)"
                (malebolge--escape reason)
                (if (eq t (alist-get 'reasonTruncated record)) ", truncated" ""))
      "")))

(defun malebolge--outcome-sentence (status record)
  "One sentence saying what STATUS means, given RECORD."
  (pcase status
    ("queued" "queued: it waits for a boundary, and is not delivered")
    ("placed" "placed in the conversation; not yet delivered")
    ("done" "done")
    ("refused" (concat "refused by the daemon; nothing was submitted"
                       (malebolge--reason-suffix record)))
    ("unanswered-before-placement"
     (concat "no record of it was placed; recover it if you want it sent"
             (malebolge--reason-suffix record)))
    ("unanswered-after-placement"
     (concat "it was placed before its outcome became unknown"
             (malebolge--reason-suffix record)))
    (_ (concat "the outcome is unknown; do not assume it was sent"
               (malebolge--reason-suffix record)))))

(defun malebolge--apply-status (entry record)
  "Record RECORD's status on ENTRY, clearing only an unchanged draft."
  (let* ((status (alist-get 'status record))
         (snapshot (plist-get entry :snapshot))
         (draft (get-buffer malebolge-draft-buffer-name))
         (admitted (member status '("queued" "placed" "done")))
         (cleared (plist-get entry :cleared))
         (unchanged (and (buffer-live-p draft)
                         (with-current-buffer draft
                           (equal snapshot
                                  (buffer-substring-no-properties
                                   (point-min) (point-max))))))
         (entry (plist-put entry :status status))
         (entry (plist-put entry :profile (alist-get 'profile record)))
         (entry (plist-put entry :conversation
                           (alist-get 'conversation record)))
         (notice (malebolge--outcome-sentence status record)))
    (cond
     ((not admitted) nil)
     ((or cleared unchanged)
      (when (and (not cleared) unchanged)
        (with-current-buffer draft (erase-buffer))
        (setq entry (plist-put entry :cleared t)))
      (setq notice (format "%s; the draft is clear" notice)))
     (t
      (setq entry (plist-put entry :retained snapshot))
      (setq notice (format "%s; your newer draft text is kept" notice))))
    (malebolge--report "%s" notice)
    (plist-put entry :resolved
               (not (member status '("queued" "unanswered-before-placement"
                                     "unanswered-after-placement" "unknown"))))))

(defun malebolge--apply-outcome (record)
  "Apply RECORD's admission or settlement status to its tracked submission."
  (if (not (malebolge--outcome-valid-p record))
      (malebolge--fail "an admission or settlement record was malformed")
    (when (malebolge--accepts-p (alist-get 'profile record)
                                (alist-get 'conversation record)
                                (alist-get 'revision record))
      (let ((request-id (alist-get 'requestId record)))
        (malebolge--map-pending
         (lambda (entry)
           (if (equal request-id (plist-get entry :request-id))
               (malebolge--apply-status entry record)
             entry)))))))

;;; Starting, stopping and timing out

(defun malebolge--cancel-startup-timer ()
  "Cancel the pending startup timeout, if any."
  (let ((timer (malebolge--state :timer)))
    (when (timerp timer) (cancel-timer timer))
    (malebolge--set-state :timer nil)))

(defun malebolge--collect-stderr (process chunk)
  "Append CHUNK to PROCESS's buffer: the attach client's standard error.
Standard error is diagnostics, never a record channel, so nothing
inserted here is ever parsed."
  (let ((buffer (process-buffer process)))
    (when (buffer-live-p buffer)
      (with-current-buffer buffer
        (goto-char (point-max))
        (insert chunk)))))

(defun malebolge--start-client (buffer arguments)
  "Start `malebolge-attach-command' plus ARGUMENTS as BUFFER's process.
Return `(PROCESS . STDERR)': PROCESS's standard output is the framed
record channel, and STDERR is a pipe whose buffer collects the
client's standard error.  The child gets pipes rather than a pty, so
`[status]' notices and skew explanations cannot arrive on the record
channel at all."
  (let ((errors (get-buffer-create malebolge--stderr-buffer-name)))
    (with-current-buffer errors
      (let ((inhibit-read-only t)) (erase-buffer)))
    (let* ((stderr (make-pipe-process :name "malebolge-attach-stderr"
                                      :buffer errors
                                      :filter #'malebolge--collect-stderr
                                      :sentinel #'ignore
                                      :noquery t))
           (process nil))
      (condition-case err
          (setq process
                (make-process :name "malebolge"
                              :buffer buffer
                              :command (append malebolge-attach-command
                                               arguments)
                              :filter #'malebolge--receive
                              :sentinel #'malebolge--sentinel
                              :stderr stderr
                              :connection-type 'pipe
                              :noquery t))
        (error
         (when (process-live-p stderr) (delete-process stderr))
         (when (buffer-live-p errors) (kill-buffer errors))
         (signal (car err) (cdr err))))
      (cons process stderr))))

(defun malebolge--stderr-text ()
  "The client's standard error so far, as raw text.
Empty when the client wrote nothing, or when this attachment has no
stderr pipe.  It is escaped line by line where it is shown, so the
lines stay separate."
  (let* ((stderr (malebolge--state :stderr))
         (buffer (and (processp stderr) (process-buffer stderr))))
    (when (and (processp stderr) (process-live-p stderr))
      ;; The client may have exited only just now: its last line can still
      ;; be in flight, so give the pipe one bounded chance to deliver it.
      (accept-process-output stderr 0.05))
    (if (not (buffer-live-p buffer))
        ""
      (with-current-buffer buffer
        (buffer-substring-no-properties (point-min) (point-max))))))

(defun malebolge--startup-diagnostics ()
  "What the client said instead of a hello record: stdout, then stderr."
  (let ((out (string-trim (or (malebolge--state :startup) "")))
        (err (string-trim (malebolge--stderr-text))))
    (cond ((string-empty-p out) err)
          ((string-empty-p err) out)
          (t (concat out "\n" err)))))

(defun malebolge--diagnostic-lines (text)
  "Diagnostic transcript lines for TEXT, escaped and prefixed once per line."
  (mapcar (lambda (line) (concat "  " (malebolge--escape line)))
          (split-string (string-trim text) "\n" t)))

(defun malebolge--client-said-lines ()
  "Diagnostic transcript lines for whatever the client left on stderr.
Empty when there is nothing to say; these lines are attributed to the
client, so they are never mistaken for the daemon's own words."
  (let ((text (string-trim (malebolge--stderr-text))))
    (if (string-empty-p text)
        nil
      (append (list "the client said:")
              (malebolge--diagnostic-lines text)))))

(defun malebolge--startup-failure-lines (reason diagnostics)
  "The transcript lines a startup failure shows for REASON and DIAGNOSTICS."
  (let ((lines (list (format "malebolge-attach did not start the framed \
protocol: %s" reason)
                     (concat "update malebolge-attach and restart the daemon so it "
                             "supports --emacs-v1; the draft is kept"))))
    (if (string-empty-p (string-trim (or diagnostics "")))
        lines
      (append lines
              (list "the client said:")
              (malebolge--diagnostic-lines diagnostics)))))

(defun malebolge--stop (reason lines)
  "End this framed attachment for REASON, showing LINES and keeping copies."
  (unless (eq (malebolge--state :phase) 'failed)
    (malebolge--set-state :phase 'failed)
    (malebolge--cancel-startup-timer)
    (malebolge--mark-unresolved-unknown)
    (malebolge--show-queue-unavailable reason)
    (malebolge--set-state :buffer "")
    ;; The host context belongs to the attachment that chose it, so a stopped
    ;; attachment holds none; a refused or cancelled switch never reaches here.
    (malebolge--set-state :context nil)
    (let* ((process (malebolge--state :process))
           (stderr (malebolge--state :stderr))
           (errors (and (processp stderr) (process-buffer stderr))))
      (malebolge--set-state :process nil)
      (malebolge--set-state :stderr nil)
      (when (process-live-p process) (delete-process process))
      (when (and (processp stderr) (process-live-p stderr))
        (delete-process stderr))
      (when (buffer-live-p errors) (kill-buffer errors)))
    (dolist (line lines) (malebolge--insert-status line))
    (malebolge--report "%s" reason)))

(defun malebolge--fail (reason)
  "Stop the attachment for REASON: a malformed record, or a lost queue."
  (malebolge--stop reason
                   (append (list (format "the attachment stopped: %s" reason)
                                 "no further outcome will arrive; retained texts are kept")
                           (malebolge--client-said-lines))))

(defun malebolge--fail-startup (reason)
  "Stop the attachment because the client never started, for REASON."
  (malebolge--stop reason
                   (malebolge--startup-failure-lines
                    reason (malebolge--startup-diagnostics))))

(defun malebolge--startup-expired (process generation)
  "Stop an attachment that never got its hello: PROCESS, GENERATION."
  (when (and malebolge--attachment
             (eq process (malebolge--state :process))
             (equal generation (malebolge--state :generation))
             (eq (malebolge--state :phase) 'starting))
    (malebolge--fail-startup
     (format "no hello record arrived within %s seconds" malebolge-startup-timeout))))

(defun malebolge--sentinel (process _event)
  "Handle PROCESS's exit for the framed attachment."
  (when (and malebolge--attachment (eq process (malebolge--state :process)))
    (unless (process-live-p process)
      (pcase (malebolge--state :phase)
        ('starting
         (malebolge--fail-startup "the attach client exited before its hello record"))
        ('ready
         (if (string-empty-p (malebolge--state :buffer))
             ;; A clean end adds no line of the daemon's own: the transcript
             ;; simply stops, the queue says it is unavailable, and the
             ;; operator is told with a message.  Anything the client left
             ;; on stderr is still shown, attributed to the client, so a
             ;; handed-back skew refusal is not silence.
             (malebolge--stop
              "the attachment ended, so no further outcome will arrive"
              (malebolge--client-said-lines))
           (malebolge--fail
            "the attachment ended with an incomplete final record")))))))

(defun malebolge--begin (process &optional stderr context)
  "Start framing PROCESS's output as the attached `--emacs-v1' client.
STDERR is the pipe collecting the client's standard error, or nil when
this attachment has none.  CONTEXT is the new attachment's host
context, taken from the invoking buffer; nil starts it `absent'."
  (setq malebolge--last-report nil)
  (let ((generation (1+ (or (plist-get malebolge--attachment :generation) 0))))
    (setq malebolge--attachment
          (list :process process :stderr stderr :phase 'starting
                :startup "" :buffer "" :pending nil :revision nil
                :target nil :generation generation :timer nil
                :context (or context 'absent)))
    (malebolge--show-queue-unavailable "this attachment has shown no queue yet")
    (set-process-filter process #'malebolge--receive)
    (set-process-sentinel process #'malebolge--sentinel)
    (let ((buffer (process-buffer process)))
      (when (buffer-live-p buffer)
        (with-current-buffer buffer
          (goto-char (point-max))
          ;; `comint-exec' would do this; the transcript is started with
          ;; `make-process' now, so the process mark is set here instead.
          (set-marker (process-mark process) (point)))))
    (malebolge--set-state
     :timer (run-at-time malebolge-startup-timeout nil
                         (apply-partially #'malebolge--startup-expired
                                          process generation)))))

;;; Tracking one submitted snapshot

(defun malebolge--pending-for (request-id)
  "The tracked submission whose request id is REQUEST-ID, or nil."
  (let (found)
    (dolist (entry (malebolge--state :pending) found)
      (when (equal request-id (plist-get entry :request-id))
        (setq found entry)))))

(defun malebolge--awaiting-submission-p ()
  "Whether a tracked submission has not been acknowledged at all yet."
  (let ((awaiting nil))
    (dolist (entry (malebolge--state :pending) awaiting)
      (when (null (plist-get entry :status)) (setq awaiting t)))))

(defun malebolge--entry-target-label (entry)
  "How ENTRY's bound target reads in a message."
  (let ((profile (plist-get entry :profile))
        (conversation (plist-get entry :conversation)))
    (if (and profile conversation)
        (format "%s conversation %s" profile conversation)
      "an earlier attachment")))

(defun malebolge--target-agrees-p (entry)
  "Whether ENTRY's submission may be resent on the current attachment."
  (let ((target (malebolge--state :target)))
    (or (equal (plist-get entry :generation) (malebolge--state :generation))
        (and target
             (equal (plist-get entry :profile) (car target))
             (equal (plist-get entry :conversation) (cdr target))))))

(defun malebolge--tracked-payload-entry (text mode context)
  "The most recent tracked submission whose payload is TEXT, MODE, CONTEXT.
The tracked entry is what makes a resend the *same* submission: it
carries the nonce its request id was minted with, so the identical
payload can be sent under the identical id."
  (let (found)
    (dolist (entry (malebolge--state :pending) found)
      (when (and (equal text (plist-get entry :snapshot))
                 (equal mode (plist-get entry :mode))
                 (equal context (plist-get entry :context)))
        (setq found entry)))))

(defun malebolge--send-snapshot (text mode context)
  "Send TEXT as one operator input of MODE and CONTEXT, tracking it.
MODE is `steer' or `followUp'; CONTEXT is `absent', `null' or a path
string.  All three are hashed, so an identical payload reuses its
tracked nonce and id while a changed one mints a fresh id.  A host path
past the wire's bound is refused before anything is sent."
  (malebolge--check-context context)
  (let* ((tracked (malebolge--tracked-payload-entry text mode context))
         (nonce (or (plist-get tracked :nonce) (malebolge--nonce)))
         (request-id (malebolge--request-id text mode context nonce))
         (entry (malebolge--pending-for request-id)))
    (cond
     ((and entry (not (plist-get entry :resolved)))
      (unless (malebolge--target-agrees-p entry)
        (user-error "malebolge: that submission belongs to %s, not to this \
attachment; its text is kept" (malebolge--entry-target-label entry)))
      (malebolge--send-frame (list :type "input" :content text
                                  :requestId request-id)
                            mode context)
      (malebolge--report "resent the same submission; waiting for the daemon"))
     ((malebolge--awaiting-submission-p)
      (user-error "malebolge: a submission is still awaiting its \
acknowledgement; send the same payload to resend it, or M-x malebolge-recover"))
     (t
      (malebolge--send-frame (list :type "input" :content text
                                  :requestId request-id)
                            mode context)
      (malebolge--set-state
       :pending (append (malebolge--state :pending)
                        (list (list :request-id request-id
                                    :nonce nonce
                                    :snapshot text
                                    :mode mode
                                    :context context
                                    :generation (malebolge--state :generation)
                                    :profile nil :conversation nil
                                    :status nil :cleared nil
                                    :resolved nil))))
      (malebolge--report "sent %d characters; waiting for the daemon to admit them"
                         (length text))))))

;;;###autoload
(defun malebolge-recover ()
  "Restore a retained submission's text to the draft, without sending it."
  (interactive)
  (let ((entries (malebolge--state :pending)))
    (unless entries
      (user-error "malebolge: no submission is tracked"))
    (let* ((labels (mapcar (lambda (entry)
                             (cons (format "%s [%s] %s"
                                           (plist-get entry :request-id)
                                           (or (plist-get entry :status) "awaiting")
                                           (malebolge--summary
                                            (plist-get entry :snapshot)))
                                   entry))
                           entries))
           (choice (completing-read "Recover submission: " labels nil t))
           (entry (cdr (assoc choice labels)))
           (draft (malebolge--pop-to-draft)))
      (with-current-buffer draft
        (let ((empty (string-empty-p (buffer-string))))
          (goto-char (point-max))
          (unless empty (insert "\n\n"))
          (insert (plist-get entry :snapshot))))
      (malebolge--report "restored request %s to the draft; sending it again resends it"
                         (plist-get entry :request-id)))))

;;; Choosing the conversation to attach to

(defvar malebolge--detach-timeout 2.0
  "Seconds to wait for a detached client to exit before deleting it.")

(defvar malebolge--list-timeout 5.0
  "Seconds to wait for one client call to answer before giving up.
Every call through `malebolge--client' is bounded by it.")

(defun malebolge--attach-arguments (target)
  "Extra arguments for the attach client when it should open TARGET.
TARGET is nil for root, `new', a conversation id, `(new . TOPIC)' for a
new conversation in TOPIC, or `(latest . TOPIC)' for that topic's
latest.  The client is asked for the framed `--emacs-v1' output
channel: one typed JSON record per line."
  (cond ((null target) '("--emacs-v1"))
        ((equal target "new") '("--new" "--emacs-v1"))
        ((consp target)
         (if (eq (car target) 'latest)
             (list "--topic" (cdr target) "--emacs-v1")
           (list "--topic" (cdr target) "--new" "--emacs-v1")))
        (t (list "--conversation" target "--emacs-v1"))))

(defun malebolge--target-label (target)
  "How TARGET reads inside a message.
TARGET is nil for root, `new', a conversation id, `(new . TOPIC)' or
`(latest . TOPIC)'."
  (cond ((equal target "new") "a new conversation")
        ((consp target)
         (if (eq (car target) 'latest)
             (format "the latest conversation in %s" (cdr target))
           (format "a new conversation in %s" (cdr target))))
        (t (format "conversation %s" target))))

(defun malebolge--client (args)
  "Ask the attach client ARGS and return its output.
Run `malebolge-attach-command' plus ARGS and wait, boundedly, for it:
its standard output in a temporary buffer and its standard error in a
buffer of its own.  Return a plist (:stdout TEXT :stderr TEXT) when the
client exits 0.  A client that fails signals `user-error' naming ARGS
and quoting its output; one still running after
`malebolge--list-timeout' is deleted and signals one saying the outcome
is unknown, because a call that never answered is not a call that
failed."
  (with-temp-buffer
    (let* ((invocation (string-join args " "))
           (stderr (generate-new-buffer " *malebolge-client-stderr*"))
           (pipe (make-pipe-process :name "malebolge-client-stderr"
                                    :buffer stderr
                                    :sentinel #'ignore
                                    :noquery t)))
      (unwind-protect
          (let ((process (make-process
                          :name "malebolge-client"
                          :buffer (current-buffer)
                          :stderr pipe
                          :sentinel #'ignore
                          :connection-type 'pipe
                          :noquery t
                          :command (append malebolge-attach-command args)))
                (deadline (+ (float-time) malebolge--list-timeout)))
            (while (and (process-live-p process) (< (float-time) deadline))
              (accept-process-output process 0.05))
            (when (process-live-p process)
              (delete-process process)
              (user-error
               "malebolge: malebolge-attach %s did not answer in %s seconds; \
the outcome is unknown"
               invocation malebolge--list-timeout))
            (let ((out (buffer-string))
                  (err (with-current-buffer stderr (buffer-string)))
                  (status (process-exit-status process)))
              (unless (eql status 0)
                (user-error "malebolge: malebolge-attach %s failed: %s"
                            invocation
                            (string-trim (concat out err))))
              (list :stdout out :stderr err)))
        (when (process-live-p pipe)
          (delete-process pipe))
        (when (buffer-live-p stderr)
          (kill-buffer stderr))))))

(defun malebolge--topic-record (line)
  "LINE from `--topics' as a topic plist, or nil when LINE names none.
A record is `NAME<TAB>DIR<TAB>TOOLSET<TAB>MODEL'.  A field a topic
leaves unset prints empty, so an absent trailing field is empty too."
  (let* ((fields (split-string line "\t"))
         (name (car fields)))
    (when (and (stringp name) (not (string-empty-p name)))
      (list :name name
            :directory (or (nth 1 fields) "")
            :toolset (or (nth 2 fields) "")
            :model (or (nth 3 fields) "")))))

(defun malebolge--topics ()
  "The daemon's topics, one plist per `--topics' row.
Each is `:name', `:directory', `:toolset' and `:model'; a field the
topic leaves unset is the empty string.  The rows are parsed here once,
and `malebolge--topic-names' reads this parse rather than splitting the
listing a second way."
  (let ((stdout (plist-get (malebolge--client '("--topics")) :stdout))
        topics)
    (dolist (line (split-string (or stdout "") "\n" t))
      (let ((topic (malebolge--topic-record line)))
        (when topic (push topic topics))))
    (nreverse topics)))

(defun malebolge--topic-names ()
  "The topic names the daemon holds, `default' first as it prints it."
  (mapcar (lambda (topic) (plist-get topic :name)) (malebolge--topics)))

(defun malebolge--topic-by-name (topics name)
  "The topic in TOPICS whose name is NAME, or nil."
  (let (found)
    (dolist (topic topics found)
      (when (equal name (plist-get topic :name))
        (setq found topic)))))

(defun malebolge--topic-field (value empty)
  "VALUE when the topic set it, otherwise the words EMPTY."
  (if (or (null value) (string-empty-p value)) empty value))

(defun malebolge--topic-annotation-function (topics)
  "An annotation function over TOPICS, showing each one's model and toolset.
The completion candidates stay the plain names, so ordinary completion,
Vertico and Marginalia all see the same selectable name; only the
metadata adds the annotation beside it."
  (let ((records topics))
    (lambda (name)
      (let ((topic (malebolge--topic-by-name records name)))
        (if (null topic)
            ""
          (format "  %s | %s"
                  (malebolge--topic-field (plist-get topic :model)
                                          "default model")
                  (malebolge--topic-field (plist-get topic :toolset)
                                          "default toolset")))))))

(defconst malebolge--create-topic-label "+ create a topic"
  "The topic prompt's create action.
No topic can be named this: a name is a leading letter or digit and up to
63 more of `[a-z0-9._-]'.  A listing that does carry it is a topic, and
wins over the action, because creating that topic again would be refused.")

(defun malebolge--choose-topic (topics)
  "Ask which topic to work on: TOPICS' names plus the create action.
Each name keeps its plain spelling, with its model and toolset carried
as completion annotation metadata."
  (let* ((names (mapcar (lambda (topic) (plist-get topic :name)) topics))
         (candidates (append names (list malebolge--create-topic-label)))
         (completion-extra-properties
          (list :annotation-function
                (malebolge--topic-annotation-function topics))))
    (completing-read "Topic: " candidates nil t)))

(defconst malebolge--topic-actions
  '(("open the latest conversation" . latest)
    ("choose a conversation" . choose)
    ("create a conversation" . create)
    ("edit the model" . model)
    ("edit the toolset" . toolset))
  "The actions a chosen topic offers, in the order the prompt shows them.")

(defconst malebolge--conversation-actions
  '("open the latest conversation" "choose a conversation"
    "create a conversation")
  "The actions the reserved `default' topic offers: no topic write.")

(defun malebolge--action-labels (topic)
  "The actions the chosen TOPIC offers; `default' takes no topic write."
  (if (equal topic "default")
      malebolge--conversation-actions
    (mapcar #'car malebolge--topic-actions)))

(defun malebolge--choose-topic-for-write ()
  "Ask which topic to write, `default' aside because it takes none."
  (let ((names (remove "default" (malebolge--topic-names))))
    (completing-read "Topic: " names nil t)))

(defun malebolge--candidate-id (candidate)
  "The conversation id the candidate line CANDIDATE names, or nil.
A line is `id<TAB>topic<TAB>model', with an optional `<TAB>mark'
after it: topic and model may be empty, a mark may not, and so a
bare id or prose names nothing."
  (when (and (stringp candidate)
             (string-match
              "\\`\\([0-9]+\\)\t[^\t\n]*\t[^\t\n]*\\(?:\t[^\t\n]+\\)?\\'"
              candidate))
    (match-string 1 candidate)))

(defun malebolge--conversation-candidates (stdout)
  "The conversation lines in STDOUT, one per line, in the daemon's order.
A line is `id<TAB>topic<TAB>model', with an optional `<TAB>mark'
after it, and is offered whole so the prompt can show the topic, the
model and the mark; prose is not a candidate, nor is a line whose
mark is empty."
  (let (candidates)
    (dolist (line (split-string stdout "\n" t))
      (when (malebolge--candidate-id line)
        (push line candidates)))
    (nreverse candidates)))

(defun malebolge--choose-conversation (topic)
  "Ask which conversation in TOPIC to attach to.
The daemon's own lines come first, newest first, and the target is the
id the chosen line names.  A listing the daemon cut short says so as a
message, never as a candidate."
  (message "malebolge: asking the daemon which conversations topic %s holds..."
           topic)
  (redisplay)
  (let* ((listing (malebolge--client (list "--list" "--topic" topic)))
         (candidates (malebolge--conversation-candidates
                      (or (plist-get listing :stdout) "")))
         (diagnostics (string-trim (or (plist-get listing :stderr) ""))))
    ;; Said after the prompt: a message sent before it would be replaced by
    ;; the minibuffer's own prompt before anyone could read it.
    (prog1
        (let ((choice (completing-read (format "Conversation in %s: " topic)
                                       candidates nil t)))
          (or (malebolge--candidate-id choice)
              (user-error "malebolge: topic %s has no conversation %s"
                          topic choice)))
      (unless (string-empty-p diagnostics)
        (message "malebolge: %s" diagnostics)))))

(defconst malebolge--toolsets '("interactive" "mail")
  "The room's documented toolset names.
The daemon's per-profile policy decides whether a name is allowed, and
its refusal is the authority; this list only offers the documented room
set, and repeating it here is a recorded drift risk.")

(defun malebolge--model-refs ()
  "The catalogue's model refs, as `--models' prints them, one per line."
  (split-string (or (plist-get (malebolge--client '("--models")) :stdout) "")
                "\n" t))

(defun malebolge--set-topic (name model toolset)
  "Write topic NAME's MODEL and TOOLSET in one `--set-topic' call.
Each field is nil (leave it absent), `none' (clear it) or the chosen
value, so an edit never rewrites a field the operator did not choose.
This is the one topic write path; a timeout is `malebolge--client's
unknown outcome and is never retried here."
  (let ((args (list "--set-topic" name)))
    (pcase model
      ('none (setq args (append args '("--no-model"))))
      ((pred stringp) (setq args (append args (list "--model" model)))))
    (pcase toolset
      ('none (setq args (append args '("--no-toolset"))))
      ((pred stringp) (setq args (append args (list "--toolset" toolset)))))
    (malebolge--client args)))

(defun malebolge--choose-model (topic)
  "Ask for TOPIC's model, over the catalogue's refs plus `default'.
`default' means no override, so the caller leaves the field absent."
  (let ((choice (completing-read (format "Model for %s: " topic)
                                 (append (malebolge--model-refs)
                                         '("default"))
                                 nil t)))
    (unless (equal choice "default") choice)))

(defun malebolge--choose-toolset (topic)
  "Ask for TOPIC's toolset, over the room set plus `default'.
`default' means no override, so the caller leaves the field absent."
  (let ((choice (completing-read (format "Toolset for %s: " topic)
                                 (append malebolge--toolsets '("default"))
                                 nil t)))
    (unless (equal choice "default") choice)))

(defun malebolge--new-topic-name ()
  "Ask for a new topic's name and check it before any write.
The daemon applies the same rule; checking here refuses an empty name or
the reserved `default' without a round trip."
  (let ((name (read-string "New topic name: ")))
    (cond ((equal name "default")
           (user-error
            "malebolge: `default' is reserved and takes no topic write"))
          ((not (string-match-p "\\`[a-z0-9][a-z0-9._-]\\{0,63\\}\\'" name))
           (user-error
            "malebolge: a topic name is a letter or digit and up to 63 of \
[a-z0-9._-]"))
          (t name))))

(defun malebolge--create-topic ()
  "Create a topic: ask its name, model and toolset, then send one write.
Every field is collected before the write, so cancelling any question
makes no call, and an unset field is left absent rather than cleared.
Nothing is attached afterwards: a topic write never switches
conversations."
  (let* ((name (malebolge--new-topic-name))
         (model (malebolge--choose-model name))
         (toolset (malebolge--choose-toolset name)))
    (malebolge--set-topic name model toolset)
    (malebolge--report
     "created topic %s; run C-u M-x malebolge-attach to open it" name)))

(defun malebolge--edit-topic-model (topic)
  "Write TOPIC's model, leaving its directory and toolset absent.
Choosing `none' clears the model, so the daemon's default applies."
  (let ((choice (completing-read (format "Model for %s: " topic)
                                 (append (malebolge--model-refs) '("none"))
                                 nil t)))
    (if (equal choice "none")
        (progn
          (malebolge--set-topic topic 'none nil)
          (malebolge--report
           "new conversations in topic %s take the daemon default model"
           topic))
      (malebolge--set-topic topic choice nil)
      (malebolge--report "topic %s now uses %s" topic choice))))

(defun malebolge--edit-topic-toolset (topic)
  "Write TOPIC's toolset, leaving its directory and model absent.
Choosing `none' clears it, so the profile's default applies."
  (let ((choice (completing-read (format "Toolset for %s: " topic)
                                 (append malebolge--toolsets '("none"))
                                 nil t)))
    (if (equal choice "none")
        (progn
          (malebolge--set-topic topic nil 'none)
          (malebolge--report
           "new conversations in topic %s take the profile default toolset"
           topic))
      (malebolge--set-topic topic nil choice)
      (malebolge--report "new conversations in topic %s use the %s toolset"
                         topic choice))))

(defun malebolge--topic-action (topic)
  "Ask what to do with TOPIC, and return the attach target or `none'.
A create or an edit writes and returns `none': the chooser never
switches conversations unless the operator chose a conversation action."
  (let* ((labels (malebolge--action-labels topic))
         (choice (completing-read (format "Action on topic %s: " topic)
                                  labels nil t))
         (action (cdr (assoc choice malebolge--topic-actions))))
    (pcase action
      ('latest (cons 'latest topic))
      ('choose (malebolge--choose-conversation topic))
      ('create (cons 'new topic))
      ('model (malebolge--edit-topic-model topic) 'none)
      ('toolset (malebolge--edit-topic-toolset topic) 'none)
      (_ (user-error "malebolge: %s is not an action on topic %s"
                     choice topic)))))

(defun malebolge--choose-target ()
  "Ask which topic, then what to do with it, and return the attach target.
The topic comes first, each name annotated with its model and toolset,
plus one create action; then one action prompt.  Return `none' when the
action attaches nowhere: creating a topic and editing a field both write
without a switch.  A cancelled prompt signals `quit' before anything is
torn down."
  (message "malebolge: asking the daemon which topics it holds...")
  (redisplay)
  (let* ((topics (malebolge--topics))
         (choice (malebolge--choose-topic topics))
         (topic (malebolge--topic-by-name topics choice)))
    (cond (topic (malebolge--topic-action (plist-get topic :name)))
          (t (malebolge--create-topic)
             'none))))

(defun malebolge--refuse-pending-draft ()
  "Refuse a conversation switch while the draft holds unsent text."
  (let ((draft (get-buffer malebolge-draft-buffer-name)))
    (when (and draft
               (with-current-buffer draft
                 (not (string-blank-p (buffer-substring-no-properties
                                       (point-min) (point-max))))))
      (user-error "malebolge: the draft holds unsent text; \
submit it (C-c C-c) or clear it before switching"))))

(defun malebolge--await-exit (process)
  "Wait for PROCESS to exit, boundedly, then delete it if it survives.
The client leaves on the `quit' frame; one that does not is not going to."
  (let ((deadline (+ (float-time) malebolge--detach-timeout)))
    (while (and (process-live-p process) (< (float-time) deadline))
      (accept-process-output process 0.05)))
  (when (process-live-p process)
    (delete-process process)))

(defun malebolge--detach-waiting ()
  "Detach the live client and wait, boundedly, for it to exit."
  (when (malebolge--live-process)
    (malebolge-quit)
    (malebolge--await-exit (get-buffer-process malebolge-buffer-name))))

(defun malebolge--follow (buffer)
  "Put BUFFER's point, and every window showing it, at its end.
Comint follows only a window whose point is at the process mark.  A
switch's erase clamps every window there as well, so this is a
guarantee rather than the mechanism -- one that survives a switch
which does not erase (DEC-009)."
  (with-current-buffer buffer
    (goto-char (point-max))
    (dolist (window (get-buffer-window-list buffer nil t))
      (set-window-point window (point-max)))))

(defun malebolge--start-transcript (target context)
  "Start the attach client in the transcript buffer, attached to TARGET.
TARGET is nil for root, `new', a conversation id, `(new . TOPIC)' for a
new conversation in TOPIC, or `(latest . TOPIC)' for that topic's
latest.  CONTEXT is the new attachment's host context.  A client that
will not start is reported for root as a `[status]' line, as it always
has been; for a chosen TARGET it signals `user-error' instead, leaving
the transcript empty rather than silently attaching somewhere else."
  (let ((buffer (get-buffer-create malebolge-buffer-name)))
    (with-current-buffer buffer
      (unless (derived-mode-p 'malebolge-transcript-mode)
        (malebolge-transcript-mode)))
    (unless (comint-check-proc buffer)
      ;; The transcript is derived: clear it before the new process's
      ;; snapshot can arrive, so the snapshot fills it once.
      (let ((inhibit-read-only t))
        (with-current-buffer buffer (erase-buffer)))
      (let ((started nil))
        (condition-case err
            (setq started (malebolge--start-client
                           buffer (malebolge--attach-arguments target)))
          (error
           (if target
               (user-error "malebolge: cannot attach to %s: %s"
                           (malebolge--target-label target)
                           (error-message-string err))
             (let ((inhibit-read-only t))
               (with-current-buffer buffer
                 (insert (format "[status] cannot start %s: %s\n"
                                 (car malebolge-attach-command)
                                 (error-message-string err))))))))
        (when (car-safe started)
          (malebolge--begin (car started) (cdr started) context))))
    buffer))

;;;###autoload
(defun malebolge-attach (&optional choose)
  "Attach to the malebolge daemon and open its companion draft buffer.
With a prefix argument, ask the daemon for its topics first and then
what to do with the chosen one: topic, action, draft check, detach,
attach, so nothing is torn down before the decisions that could refuse
it.  A topic creation or a field edit writes and attaches nowhere.
Without a prefix argument, attach to root as always; the host context
either way starts from the invoking buffer's `default-directory'."
  (interactive "P")
  (let* ((context (malebolge--origin-context))
         (chosen (and choose (malebolge--choose-target))))
    (unless (eq chosen 'none)
      (when chosen
        (malebolge--refuse-pending-draft)
        (malebolge--detach-waiting))
      (let ((buffer (malebolge--start-transcript chosen context)))
        (pop-to-buffer buffer)
        (when chosen
          (malebolge--follow buffer))
        (malebolge--pop-to-draft)))
    nil))

;;;###autoload
(defun malebolge-set-topic-model ()
  "Set the model that a topic's new conversations are created with.
A thin wrapper over the chooser's edit-model action: ask for a topic,
`default' aside because it takes none, then for a model among the
daemon's catalogue refs, plus `none' to leave the topic on the default
model.  A refusal is the client's own `user-error', reported as it
comes."
  (interactive)
  (malebolge--edit-topic-model (malebolge--choose-topic-for-write)))

(defun malebolge--draft-text ()
  "The draft buffer's exact text; signal when there is no draft buffer."
  (let ((draft (get-buffer malebolge-draft-buffer-name)))
    (unless draft
      (user-error "malebolge: no draft buffer; use C-c C-e to start one"))
    (with-current-buffer draft
      (buffer-substring-no-properties (point-min) (point-max)))))

(defun malebolge--submit-draft (mode)
  "Send the whole draft as one operator input of MODE.
The frame carries the attachment's host context, so the digest binds the
same three fields the daemon validates.  An all-whitespace draft is
refused; the exact text is sent otherwise, untrimmed."
  (let ((text (malebolge--draft-text)))
    (when (string-blank-p text)
      (user-error "malebolge: the draft is empty"))
    (malebolge--send-snapshot text mode (malebolge--context))))

;;;###autoload
(defun malebolge-draft ()
  "Show and focus the draft buffer, creating it when needed."
  (interactive)
  (let ((draft (malebolge--pop-to-draft)))
    (pop-to-buffer draft)
    (goto-char (point-max))))

;;;###autoload
(defun malebolge-submit ()
  "Send the whole draft as one steer, keeping it until an outcome.
The frame carries a request id bound to the exact text, the `steer'
mode and the attachment's host context, so an identical resend of a lost
submission reuses that id.  The draft is cleared only by a matching
`queued', `placed' or `done' acknowledgement, and only while it still
holds exactly what was sent."
  (interactive)
  (malebolge--submit-draft "steer"))

;;;###autoload
(defun malebolge-follow-up ()
  "Send the whole draft as one follow-up, keeping it until an outcome.
The same draft and the same host context as `malebolge-submit'; only the
delivery mode differs, so it is a different payload with its own request
id."
  (interactive)
  (malebolge--submit-draft "followUp"))

;;;###autoload
(defun malebolge-abort ()
  "Abort the daemon's current run."
  (interactive)
  (malebolge--send-frame '(:type "abort")))

;;;###autoload
(defun malebolge-compact (&optional instructions)
  "Compact the daemon transcript, optionally including INSTRUCTIONS."
  (interactive (list (read-string "Compact instructions (optional): ")))
  (malebolge--send-frame (if (string-empty-p (or instructions ""))
                             '(:type "compact")
                           (list :type "compact" :instructions instructions))))

;;;###autoload
(defun malebolge-orient ()
  "Ask the daemon to re-send SATAN's fresh boot context as an input.
Use it once compaction has folded the conversation's first one away."
  (interactive)
  (malebolge--send-frame '(:type "orient")))

;;;###autoload
(defun malebolge-quit ()
  "Detach this client; the daemon and the draft are untouched."
  (interactive)
  (malebolge--send-frame '(:type "quit")))

;;;###autoload
(defun malebolge-help ()
  "Show the draft workflow and its key bindings."
  (interactive)
  (with-help-window (help-buffer)
    (princ "Malebolge draft

The draft buffer holds one message.  It is plain text: RET inserts a
newline, pasting keeps every line, and nothing is sent until you submit.
Only an all-whitespace draft is refused; leading spaces, blank interior
lines, trailing spaces and leading `/` are preserved.

")
    (princ "In the draft:\n  ")
    (princ malebolge--draft-key-summary)
    (princ "\n\nIn the transcript, the same controls and:\n  ")
    (princ malebolge--transcript-key-summary)
    (princ "

C-c C-c submits the exact draft text as one steer: it waits for a
boundary and cannot interrupt a running tool.  C-c C-f submits the same
draft as a follow-up, with the same host context; only the delivery mode
differs, so it is a new payload with its own request id.  The draft is
kept until the daemon acknowledges that submission, and cleared only
while it still holds exactly what was sent; a changed draft keeps every
character and says the earlier snapshot was admitted.  `M-x
malebolge-recover' restores a retained submission's text to the draft
without sending it, and `M-x malebolge-queue' shows the attached
conversation's queue.  C-c C-a aborts the current run, C-c RET compacts
the transcript (prompting for optional instructions), C-c C-o re-sends
SATAN's fresh boot context (percept, attention, motive) as an input, and
C-c C-q quits, detaching this client.  None of them clear or alter the
draft.  The transcript is read-only; C-c C-e (or RET there) returns you
to the draft.

Host context

Each attachment holds an optional host project directory, shown at the
left of the draft's header.  A new attachment starts with the invoking
buffer's `default-directory' when that is a local directory, and starts
with none when it is remote or missing.  C-c C-d chooses another local
directory and C-u C-c C-d clears it, and the header says which it is.
Choosing or clearing sends nothing: the selection travels with the next
submission as data for a model-visible note, never as the room's working
directory.

Topics

`M-x malebolge-attach' with a prefix argument asks for a topic first,
annotated with its model and toolset, plus an action that creates one.
A second prompt then opens the latest conversation, chooses one, creates
one, or edits the topic's model or toolset.  The reserved `default'
topic offers conversation actions only.  Creating or editing a topic
sends one write and attaches nothing.  `M-x malebolge-set-topic-model'
sets a topic's model on its own.

Following

A transcript window follows process output while its point is at the end
of the buffer.  After you scroll back to read older text it keeps its
place; M-> (or any other move to the end) resumes following.

Colours

Each speaker turn is shown in its speaker's face: your turns in
`malebolge-user-face', SATAN's turns in `malebolge-satan-face' (red by
default).  A turn runs from its label line (`You:', `Satan:',
`Satan (continued):', `Satan (revised):') to the next label.  A post from
another thread (`[thread] post from 12 (research)') opens a turn of its
own in `malebolge-thread-face', and a wake (`[wake] scheduled by 12') in
`malebolge-wake-face', so neither colours its body as the previous
speaker's.  Lines beginning `[tool]' and `[status]' keep their own faces,
`malebolge-tool-face' and `malebolge-status-face'.  So do `[thread]'
lines, which take `malebolge-thread-face', except a reaped family's
(`[thread] family 12/340 reaped: ...'), which takes `malebolge-reap-face'.")))

;;;###autoload
(defun malebolge-start ()
  "Start satan-mcp if available, start the daemon unit, and attach."
  (interactive)
  (if (not (fboundp 'satan-mcp-start))
      (message "malebolge: satan-mcp not loaded; the daemon has no SATAN tools")
    (condition-case err (satan-mcp-start)
      (error (message "malebolge: satan-mcp not started (%s); the daemon has no SATAN tools"
                      (error-message-string err)))))
  (malebolge--systemctl "start")
  (malebolge-attach))

;;;###autoload
(defun malebolge-stop ()
  "Stop the daemon unit."
  (interactive)
  (malebolge--systemctl "stop"))

(provide 'malebolge)
;;; malebolge.el ends here
