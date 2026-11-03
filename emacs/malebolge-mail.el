;;; malebolge-mail.el --- Read and act on mail plans from malebolge -*- lexical-binding: t; -*-

;;; Commentary:

;; Read and act on mail plans written by the malebolge daemon.
;;
;; A plan is a JSON file in `malebolge-mail-plans-directory'.  It is
;; untrusted: any process that can write that directory can forge one, and
;; every string inside it (subjects, sender names, the agent's rationale)
;; is written by someone else.  Two rules keep that text harmless on
;; screen:
;;
;; - Every plan string the renderer inserts goes through
;;   `malebolge-mail--foreign-line' (runs of control, format, separator
;;   and space characters become one space; long text keeps its first
;;   MAX-1 code points and an ellipsis) and then
;;   `malebolge-mail--org-safe' ("[[" and "]]" are split, "|" becomes a
;;   broken bar, and a leading "*" or "#" gains a leading space).  So no
;;   plan text can start a heading, split a table row, or form a bracket
;;   link.
;;
;; - Only links the renderer makes are followable.  It builds each one
;;   with `org-link-make-string' from the opaque target
;;   "malebolge-mail:<line>.<n>" and puts the property
;;   `malebolge-mail-link' on it, holding (GROUP . MESSAGE-ID).
;;   `malebolge-mail-follow' reads that property, never buffer text, and
;;   refuses anything else.  The mode routes every org opening
;;   (`C-c C-o', mouse, TAB, direct calls of `org-open-at-point') through
;;   it via `org-open-at-point-functions', refuses Babel evaluation, and
;;   runs none of the operator's org/outline/text mode hooks, so org never
;;   acts on text in a plan.
;;
;; Two directories are involved, and they are not the same kind of place:
;;
;; - `malebolge-mail-plans-directory' is written by the daemon and is
;;   bound read-write into the agent's jail, so everything in it is
;;   untrusted.  Emacs only reads it; it never writes, renames or
;;   creates anything there.
;;
;; - `malebolge-mail-acts-directory' holds the act log `acts.jsonl' and
;;   is owned by Emacs.  It is never bound into a jail, and it must be
;;   neither the plans directory nor inside it (DEC-119).  Acts (what
;;   the operator did, including dismissing a plan) are appended there;
;;   dismissing writes a record and moves no file.
;;
;; The reader validates every field before a plan is rendered or listed
;; (`malebolge-mail--plan-of'); an invalid plan signals
;; `malebolge-mail-invalid-plan' and is skipped, named in a message.
;; Rendering is a pure function of the validated plan, the act records
;; and the server name.  I/O happens only in reading JSON and the act
;; log, appending an act, listing plans, and the commands.
;;
;; Gnus is not loaded until a link is followed or a line is opened.  RET
;; on a line (`malebolge-mail-open-line') needs Gnus already running (it
;; never starts it), requires the Gnus libraries it calls, and opens the
;; line's messages, searched by exact Message-ID, as an ephemeral nnselect
;; summary.  The line's action is marked on the matching articles in the
;; snapshot's mailboxes, never applied; `B M' (`malebolge-mail-move', in
;; those summaries only) moves the process-marked ones.  The acts the
;; operator performs there are logged by a hook on
;; `gnus-summary-article-move-hook' and after-advice on
;; `gnus-request-set-mark' (active only while `nnselect-push-info' pushes a
;; staged group); neither ever signals.
;;
;; Keys in `malebolge-mail-plan-mode':
;;   C-c C-o  follow the link at point (renderer-made links only)
;;   g        re-read the act log and re-render, keeping the line
;;   d        dismiss the plan (after confirmation, log a dismissed record)
;;   q        bury the window
;;   RET      stage the line at point in Gnus (`malebolge-mail-open-line')
;; Keys in `malebolge-mail-staged-mode' (staged summaries):
;;   B M      `malebolge-mail-move'.

;;; Code:

(require 'cl-lib)
(require 'json)
(require 'ol)
(require 'org)
(require 'range)
(require 'subr-x)

(declare-function org-gnus-follow-link "ol-gnus" (&optional group article))

;; Gnus is loaded lazily (`malebolge-mail--require-gnus'); these are its
;; entry points and variables, declared so this file compiles without it.
(declare-function gnus-alive-p "gnus-util" ())
(declare-function gnus-group-read-ephemeral-group "gnus-group"
                  (group method &optional activate quit-config request-only
                         select-articles parameters number))
(declare-function gnus-summary-buffer-name "gnus-sum" (group))
(declare-function gnus-summary-limit "gnus-sum" (articles &optional pop))
(declare-function gnus-summary-mark-article "gnus-sum"
                  (&optional article mark no-expire))
(declare-function gnus-summary-set-process-mark "gnus-sum" (article))
(declare-function gnus-summary-move-article "gnus-sum"
                  (&optional n to-newsgroup select-method action))
(declare-function gnus-activate-group "gnus-start"
                  (group &optional scan dont-check method dont-sub-check))
(declare-function gnus-data-find "gnus-sum" (number))
(declare-function gnus-data-header "gnus-sum" (data))
(declare-function nnselect-article-group "nnselect" (article))
(declare-function nnselect-article-number "nnselect" (article))
(declare-function mail-header-id "nnheader" (header))
(declare-function mail-header-number "nnheader" (header))
(defvar gnus-newsgroup-name)
(defvar gnus-newsgroup-articles)
(defvar gnus-newsgroup-processable)
(defvar gnus-summary-line-format)
(defvar gnus-summary-article-move-hook)
(defvar gnus-del-mark)
(defvar gnus-unread-mark)
(defvar gnus-ticked-mark)

(defgroup malebolge-mail nil
  "Read and act on mail plans written by malebolge."
  :group 'malebolge
  :prefix "malebolge-mail-")

(defcustom malebolge-mail-plans-directory nil
  "Directory holding the mail plans written by the malebolge daemon.
There is no default: an unset value is a `user-error' naming this
variable.  Set it to the directory the daemon writes plans into.
That directory is bound into the agent's jail, so Emacs only reads
it; it never writes there."
  :type '(choice (const :tag "Unset" nil) directory))

(defcustom malebolge-mail-acts-directory nil
  "Directory holding the mail act log `acts.jsonl'.
This directory is owned by Emacs: it must not be bound into any jail,
and it must not be the plans directory or inside it.  There is no
default: an unset value is a `user-error' naming this variable."
  :type '(choice (const :tag "Unset" nil) directory))

(defcustom malebolge-mail-server "fastmail"
  "Gnus IMAP server name the plan's mailboxes live on."
  :type 'string)

;;; Settings

(defun malebolge-mail--plans-directory ()
  "Return `malebolge-mail-plans-directory', expanded.
Signal `user-error' naming the variable when it is unset."
  (unless malebolge-mail-plans-directory
    (user-error "Set `malebolge-mail-plans-directory' to the mail plans directory"))
  (expand-file-name malebolge-mail-plans-directory))

(defun malebolge-mail--acts-directory ()
  "Return `malebolge-mail-acts-directory', expanded.
Signal `user-error' naming the variable when it is unset, or when it
is the plans directory or inside it: that directory is writable by
the agent's jail."
  (unless malebolge-mail-acts-directory
    (user-error "Set `malebolge-mail-acts-directory' to the mail acts directory"))
  (let* ((dir (expand-file-name malebolge-mail-acts-directory))
         (plans (and malebolge-mail-plans-directory
                     (expand-file-name malebolge-mail-plans-directory))))
    (when (and plans (file-in-directory-p dir plans))
      (user-error
       "`malebolge-mail-acts-directory' must not be the plans directory or inside it"))
    dir))

;;; JSON

(defun malebolge-mail--read-json (file)
  "Parse FILE as UTF-8 JSON and return it as alists and lists.
Object keys become symbols, JSON null becomes `:null' and false
becomes `:false'."
  (with-temp-buffer
    (let ((coding-system-for-read 'utf-8))
      (insert-file-contents file))
    (goto-char (point-min))
    (json-parse-buffer :object-type 'alist
                       :array-type 'list
                       :null-object :null
                       :false-object :false)))

;;; Text rules

(defconst malebolge-mail--foreign-categories '(Cc Cf Zl Zp Zs)
  "Unicode general categories `malebolge-mail--foreign-line' replaces.")

(defun malebolge-mail--foreign-char-p (char)
  "Non-nil when CHAR is a control, format, separator or space character."
  (memq (get-char-code-property char 'general-category)
        malebolge-mail--foreign-categories))

(defun malebolge-mail--foreign-line (text max)
  "Turn foreign TEXT into at most MAX characters of one line.
Each run of control, format, separator or space characters becomes
one space, the ends are trimmed, and longer text keeps its first
MAX-1 code points plus an ellipsis."
  (let ((out nil)
        (pending-space nil))
    (dolist (char (string-to-list text))
      (if (malebolge-mail--foreign-char-p char)
          (setq pending-space t)
        (when (and pending-space out)
          (push ?\s out))
        (setq pending-space nil)
        (push char out)))
    (let ((line (apply #'string (nreverse out))))
      (if (> (length line) max)
          (concat (substring line 0 (max 0 (1- max))) "\u2026")
        line))))

(defun malebolge-mail--message-id-p (text)
  "Non-nil when TEXT is a Message-ID the plan reader accepts.
It is 1 to 998 printable ASCII characters, contains none of `<',
`>', a double quote or a backslash, and does not start with `/'
\(gnus-search would take that as a regexp delimiter)."
  (and (stringp text)
       (<= 1 (length text) 998)
       (not (eq (aref text 0) ?/))
       (cl-every (lambda (char)
                   (and (<= ?! char)
                        (<= char ?~)
                        (not (memq char '(?< ?> ?\" ?\\)))))
                 (string-to-list text))))

(defun malebolge-mail--org-safe (text)
  "Make TEXT safe to insert into an org document.
Split every \"[[\" and \"]]\", replace \"|\" with a broken bar, and
give a leading \"*\" or \"#\" one leading space."
  (let ((out text))
    (while (string-match-p "\\[\\[" out)
      (setq out (replace-regexp-in-string "\\[\\[" "[ [" out t t)))
    (while (string-match-p "\\]\\]" out)
      (setq out (replace-regexp-in-string "\\]\\]" "] ]" out t t)))
    (setq out (replace-regexp-in-string "|" "\u00a6" out t t))
    (when (and (> (length out) 0)
               (memq (aref out 0) '(?* ?#)))
      (setq out (concat " " out)))
    out))

(defun malebolge-mail--untrusted (text max)
  "Return TEXT after both text rules, at most MAX characters.
TEXT is any plan string; nil is the empty string."
  (malebolge-mail--org-safe
   (malebolge-mail--foreign-line (if (stringp text) text "") max)))

(defun malebolge-mail--imap-path-p (text)
  "Non-nil when TEXT is an IMAP path the plan reader accepts.
It is 1 to 255 characters of general categories L, M, N, P, S or
Zs, with no double quote and no backslash."
  (and (stringp text)
       (<= 1 (length text) 255)
       (cl-every (lambda (char)
                   (and (not (memq char '(?\" ?\\)))
                        (let ((category
                               (get-char-code-property char 'general-category)))
                          (and category
                               (or (eq category 'Zs)
                                   (memq (aref (symbol-name category) 0)
                                         '(?L ?M ?N ?P ?S)))))))
                 (string-to-list text))))

;;; The validating reader

(define-error 'malebolge-mail-invalid-plan "Invalid mail plan")

(defconst malebolge-mail--actions
  '("move" "archive" "delete" "mark_read" "mark_unread" "flag" "unflag" "none")
  "Actions a plan line may carry.")

(defconst malebolge-mail--move-actions '("move" "archive" "delete")
  "Actions that move a message to the line's target mailbox.")

(defconst malebolge-mail--rfc3339-regexp
  (concat "\\`"
          "\\([0-9]\\{4\\}-[0-9]\\{2\\}-[0-9]\\{2\\}"
          "T[0-9]\\{2\\}:[0-9]\\{2\\}:[0-9]\\{2\\}\\)"
          "\\(\\.[0-9]+\\)?"
          "\\(Z\\|[+-][0-9]\\{2\\}:[0-9]\\{2\\}\\)"
          "\\'")
  "RFC 3339 timestamp.
Group 1 is the seconds part, group 2 the optional fraction, group 3
the offset.")

(defconst malebolge-mail--withheld-reasons
  '("reported" "unclassified" "missing_question" "hostile")
  "Reasons a withheld message may carry.")

(defun malebolge-mail--invalid (file reason)
  "Signal `malebolge-mail-invalid-plan' for FILE with REASON."
  (signal 'malebolge-mail-invalid-plan (list file reason)))

(defun malebolge-mail--object-p (value)
  "Non-nil when VALUE is a JSON object: a non-empty alist.
An empty array or object parses to nil, which is not an object."
  (and (consp value)
       (cl-every #'consp value)))

(defun malebolge-mail--required (alist key what file)
  "Return the value of KEY in ALIST, signalling when KEY is absent.
WHAT names the field in the error."
  (let ((pair (assq key alist)))
    (unless pair
      (malebolge-mail--invalid file (format "%s is missing" what)))
    (cdr pair)))

(defun malebolge-mail--target-path (target)
  "Return TARGET's imap_path, or nil when TARGET is null."
  (when (malebolge-mail--object-p target)
    (alist-get 'imap_path target)))

(defun malebolge-mail--validate-target (file target)
  "Validate TARGET in FILE, a non-null target object."
  (unless (malebolge-mail--object-p target)
    (malebolge-mail--invalid file "line target is not a JSON object"))
  (unless (stringp (alist-get 'mailbox_id target))
    (malebolge-mail--invalid file "line target mailbox_id is not a string"))
  (unless (malebolge-mail--imap-path-p (alist-get 'imap_path target))
    (malebolge-mail--invalid file "line target imap_path is not a valid path")))

(defun malebolge-mail--validate-withheld (file withheld)
  "Validate WITHHELD in FILE, a non-null withheld object."
  (unless (malebolge-mail--object-p withheld)
    (malebolge-mail--invalid file "message withheld is not a JSON object"))
  (unless (member (alist-get 'reason withheld) malebolge-mail--withheld-reasons)
    (malebolge-mail--invalid file "message withheld reason is not a known reason"))
  (unless (stringp (alist-get 'detail withheld))
    (malebolge-mail--invalid file "message withheld detail is not a string")))

(defun malebolge-mail--validate-from (file from)
  "Validate FROM in FILE, a non-null from object."
  (unless (malebolge-mail--object-p from)
    (malebolge-mail--invalid file "message from is not a JSON object"))
  (let ((name (malebolge-mail--required from 'name "message from name" file)))
    (unless (or (eq name :null) (stringp name))
      (malebolge-mail--invalid file "message from name is not a string or null")))
  (unless (stringp (alist-get 'email from))
    (malebolge-mail--invalid file "message from email is not a string")))

(defun malebolge-mail--validate-message (file message)
  "Validate MESSAGE, one snapshot in the plan in FILE."
  (unless (malebolge-mail--object-p message)
    (malebolge-mail--invalid file "message is not a JSON object"))
  (let ((id (alist-get 'id message))
        (mailboxes (alist-get 'mailboxes message))
        (date (alist-get 'date message))
        (withheld (malebolge-mail--required
                   message 'withheld "message withheld" file))
        (from (malebolge-mail--required message 'from "message from" file))
        (subject (malebolge-mail--required
                  message 'subject "message subject" file)))
    (unless (and (stringp id) (> (length id) 0))
      (malebolge-mail--invalid file "message id is not a non-empty string"))
    (unless (malebolge-mail--message-id-p (alist-get 'message_id message))
      (malebolge-mail--invalid file "message_id is not usable"))
    (unless (and (listp mailboxes)
                 (consp mailboxes)
                 (cl-every #'malebolge-mail--imap-path-p mailboxes))
      (malebolge-mail--invalid file "message mailboxes are not valid paths"))
    (dolist (flag (list (alist-get 'seen message) (alist-get 'flagged message)))
      (unless (or (eq flag t) (eq flag :false))
        (malebolge-mail--invalid file "message seen/flagged is not a boolean")))
    (unless (eq withheld :null)
      (malebolge-mail--validate-withheld file withheld))
    (unless (eq from :null)
      (malebolge-mail--validate-from file from))
    (unless (or (eq subject :null) (stringp subject))
      (malebolge-mail--invalid file "message subject is not a string or null"))
    (unless (and (stringp date)
                 (string-match-p malebolge-mail--rfc3339-regexp date))
      (malebolge-mail--invalid file "message date is not an RFC 3339 timestamp"))))

(defun malebolge-mail--validate-line (file line)
  "Validate LINE, one plan line in FILE."
  (unless (malebolge-mail--object-p line)
    (malebolge-mail--invalid file "line is not a JSON object"))
  (let ((number (malebolge-mail--required line 'line "line number" file))
        (action (alist-get 'action line))
        (target (malebolge-mail--required line 'target "line target" file))
        (rationale (malebolge-mail--required
                    line 'rationale "line rationale" file))
        (messages (alist-get 'messages line)))
    (unless (and (integerp number) (>= number 1))
      (malebolge-mail--invalid file "line number is not a positive integer"))
    (unless (and (stringp action) (member action malebolge-mail--actions))
      (malebolge-mail--invalid file "line action is not a known action"))
    (if (member action malebolge-mail--move-actions)
        (malebolge-mail--validate-target file target)
      (unless (eq target :null)
        (malebolge-mail--invalid
         file "only move, archive and delete lines take a target")))
    (if (equal action "none")
        (unless (eq rationale :null)
          (malebolge-mail--invalid file "the none line has a rationale"))
      (unless (stringp rationale)
        (malebolge-mail--invalid file "rationale is not a string")))
    (unless (and (listp messages) (consp messages))
      (malebolge-mail--invalid file "line messages are not a non-empty list"))
    (dolist (message messages)
      (malebolge-mail--validate-message file message))))

(defun malebolge-mail--plan-of (object file)
  "Return OBJECT when it is a valid plan read from FILE.
Otherwise signal `malebolge-mail-invalid-plan' with FILE and a
reason string.  Never trust that the daemon wrote FILE."
  (unless (malebolge-mail--object-p object)
    (malebolge-mail--invalid file "plan is not a JSON object"))
  (unless (equal (alist-get 'format object) "malebolge-mail-plan")
    (malebolge-mail--invalid file "plan format is not malebolge-mail-plan"))
  (unless (eql (alist-get 'version object) 1)
    (malebolge-mail--invalid file "plan version is not 1"))
  (let ((id (alist-get 'id object))
        (conversation (alist-get 'conversation object))
        (created (alist-get 'created_at object)))
    (unless (and (stringp id)
                 (string-match-p "\\`[A-Za-z0-9_-]\\{1,255\\}\\'" id))
      (malebolge-mail--invalid file "plan id is not 1 to 255 name characters"))
    (unless (and (stringp conversation)
                 (string-match-p "\\`[A-Za-z0-9_-]\\{1,255\\}\\'" conversation))
      (malebolge-mail--invalid file "plan conversation is not 1 to 255 name characters"))
    (unless (and (string-suffix-p ".json" file)
                 (equal id (file-name-base file)))
      (malebolge-mail--invalid file "plan id does not match the file name"))
    (unless (and (stringp created)
                 (string-match-p malebolge-mail--rfc3339-regexp created))
      (malebolge-mail--invalid file "plan created_at is not an RFC 3339 timestamp")))
  (dolist (key '(withheld_missing withheld_overflow))
    (let ((value (alist-get key object)))
      (unless (and (integerp value) (>= value 0))
        (malebolge-mail--invalid file "plan withheld count is not a natural number"))))
  (let ((lines (alist-get 'lines object)))
    (unless (and (listp lines) (consp lines))
      (malebolge-mail--invalid file "plan lines are not a non-empty list"))
    (dolist (line lines)
      (malebolge-mail--validate-line file line))
    (let ((numbers (sort (mapcar (lambda (line) (alist-get 'line line)) lines) #'<)))
      (unless (equal numbers (number-sequence 1 (length lines)))
        (malebolge-mail--invalid file "line numbers are not 1 to n, each once")))
    (let ((none-lines (cl-remove-if-not
                       (lambda (line) (equal (alist-get 'action line) "none"))
                       lines)))
      (when (> (length none-lines) 1)
        (malebolge-mail--invalid file "more than one none line"))
      (when (and none-lines
                 (not (eq (car none-lines) (car (last lines)))))
        (malebolge-mail--invalid file "the none line is not the last line"))))
  object)

(defun malebolge-mail--read-plan (file)
  "Read and validate the plan in FILE.
A parse error or an unreadable file is signalled as
`malebolge-mail-invalid-plan' too."
  (let ((object (condition-case err
                    (malebolge-mail--read-json file)
                  (error (malebolge-mail--invalid
                          file
                          (format "cannot read plan: %s"
                                  (error-message-string err)))))))
    (malebolge-mail--plan-of object file)))

(defun malebolge-mail--plan-files (dir)
  "Return the absolute names of the plans directly in DIR.
Only names ending in .json and not starting with a dot; DIR itself is
not searched, so subdirectories (if any) contribute nothing."
  (let ((dir (expand-file-name dir)))
    (if (not (file-directory-p dir))
        nil
      (cl-remove-if-not
       (lambda (file)
         (and (file-regular-p file)
              (string-suffix-p ".json" file)
              (not (string-prefix-p "." (file-name-nondirectory file)))))
       (directory-files dir t nil t)))))

(defun malebolge-mail--stamp-time (stamp)
  "Return the time value of RFC 3339 STAMP, fractions included, or nil."
  (when (and (stringp stamp)
             (string-match malebolge-mail--rfc3339-regexp stamp))
    (let* ((base (date-to-time
                  (concat (match-string 1 stamp) (match-string 3 stamp))))
           (fraction (and (match-string 2 stamp)
                          (string-to-number
                           (concat "0." (match-string 2 stamp))))))
      (+ (float-time base) (or fraction 0)))))

(defun malebolge-mail--stamp-display (stamp format)
  "Format RFC 3339 STAMP with FORMAT in local time.
An unparsable value is shown as untrusted text instead."
  (let ((time (malebolge-mail--stamp-time stamp)))
    (if time
        (format-time-string format time)
      (malebolge-mail--untrusted (or stamp "") 255))))

(defun malebolge-mail--newest-first (a b)
  "Non-nil when plan entry A is newer than B, ties by plan id."
  (let ((ta (malebolge-mail--stamp-time (alist-get 'created_at (cdr a))))
        (tb (malebolge-mail--stamp-time (alist-get 'created_at (cdr b)))))
    (cond ((< tb ta) t)
          ((< ta tb) nil)
          (t (string< (alist-get 'id (cdr a)) (alist-get 'id (cdr b)))))))

(defun malebolge-mail--valid-plans (dir)
  "Return (FILE . PLAN) for each valid plan in DIR, newest first.
An invalid file is reported with `message' naming it and the reason,
then skipped; it is never rendered or listed."
  (let (plans)
    (dolist (file (malebolge-mail--plan-files dir))
      (condition-case err
          (push (cons file (malebolge-mail--read-plan file)) plans)
        (malebolge-mail-invalid-plan
         (message "malebolge-mail: skipping %s: %s"
                  file
                  (or (nth 1 (cdr err)) "invalid plan")))))
    (sort plans #'malebolge-mail--newest-first)))

;;; Act record and log

(defun malebolge-mail--act-record (plan-id line message-id act from to result via time)
  "Build one act record; nil arguments become `:null'.
The record has exactly the keys version, time, plan, line,
message_id, act, from, to, result and via, in that order."
  (list (cons 'version 1)
        (cons 'time (or time :null))
        (cons 'plan (or plan-id :null))
        (cons 'line (or line :null))
        (cons 'message_id (or message-id :null))
        (cons 'act (or act :null))
        (cons 'from (or from :null))
        (cons 'to (or to :null))
        (cons 'result (or result :null))
        (cons 'via (or via :null))))

(defun malebolge-mail--now ()
  "Return the current UTC time as YYYY-MM-DDTHH:MM:SS.mmmZ."
  (format-time-string "%Y-%m-%dT%H:%M:%S.%3NZ" nil t))

(defun malebolge-mail--acts-file ()
  "Return the absolute name of the act log in `malebolge-mail-acts-directory'."
  (expand-file-name "acts.jsonl" (malebolge-mail--acts-directory)))

(defun malebolge-mail--append-act (record)
  "Append RECORD to the act log as one JSON line.
Create the acts directory, parents included, if it is missing.  A
failure (including an unusable `malebolge-mail-acts-directory') is a
`display-warning'; this never signals and is never silent.  Return
non-nil when the record was written, nil otherwise."
  (condition-case err
      (let ((file (malebolge-mail--acts-file)))
        (make-directory (file-name-directory file) t)
        (with-temp-buffer
          (let ((coding-system-for-write 'utf-8-unix))
            (insert (json-serialize record) "\n")
            (write-region (point-min) (point-max) file 'append 'silent)))
        t)
    (error
     (display-warning
      'malebolge-mail
      (format "Could not append a mail act record: %s" (error-message-string err))
      :warning)
     nil)))

(defun malebolge-mail--read-act-log ()
  "Return every object record in the act log, in file order.
The act log lives in `malebolge-mail-acts-directory', which is owned
by Emacs and outside any jail.  A missing act log is no records; a
line that is not a JSON object is skipped."
  (let ((file (malebolge-mail--acts-file)))
    (if (not (file-readable-p file))
        nil
      (let ((text (with-temp-buffer
                    (let ((coding-system-for-read 'utf-8))
                      (insert-file-contents file))
                    (buffer-string)))
            (records nil))
        (dolist (line (split-string text "\n" t))
          (unless (string-empty-p (string-trim line))
            (let ((record (ignore-errors
                            (json-parse-string line
                                               :object-type 'alist
                                               :array-type 'list
                                               :null-object :null
                                               :false-object :false))))
              (when (malebolge-mail--object-p record)
                (push record records)))))
        (nreverse records)))))

(defun malebolge-mail--read-acts (plan-id)
  "Return the act records for PLAN-ID, in file order.
Reads the act log in `malebolge-mail-acts-directory'; a missing log
is no records, and a line that is not a JSON object is skipped."
  (cl-remove-if-not (lambda (record)
                      (equal (alist-get 'plan record) plan-id))
                    (malebolge-mail--read-act-log)))

(defun malebolge-mail--dismissed-plan-ids ()
  "Return the ids of the plans with a dismissed act record."
  (let (ids)
    (dolist (record (malebolge-mail--read-act-log))
      (let ((id (alist-get 'plan record)))
        (when (and (equal (alist-get 'act record) "dismissed")
                   (stringp id)
                   (not (member id ids)))
          (push id ids))))
    (nreverse ids)))

;;; Line status

(defun malebolge-mail--companion-p (action act)
  "Non-nil when ACT is a companion record of ACTION.
Gnus pushes a read mark with a flag change and an unread mark with an
unflag change; those records say nothing about the line itself."
  (or (and (equal action "flag") (equal act "mark_read"))
      (and (equal action "unflag") (equal act "mark_unread"))))

(defun malebolge-mail--line-records (line acts)
  "Return ACTS that belong to LINE and are not companion records."
  (let ((number (alist-get 'line line))
        (action (alist-get 'action line)))
    (cl-remove-if-not
     (lambda (record)
       (and (eql (alist-get 'line record) number)
            (not (malebolge-mail--companion-p action (alist-get 'act record)))))
     acts)))

(defun malebolge-mail--latest-record (message-id records)
  "Return the last record in RECORDS for MESSAGE-ID, or nil."
  (let (latest)
    (dolist (record records)
      (when (equal (alist-get 'message_id record) message-id)
        (setq latest record)))
    latest))

(defun malebolge-mail--record-matches-p (action line record)
  "Non-nil when RECORD carries out ACTION for LINE."
  (let ((act (alist-get 'act record)))
    (cond
     ((member action malebolge-mail--move-actions)
      (let ((path (malebolge-mail--target-path (alist-get 'target line))))
        (and (equal act "move")
             (stringp path)
             (equal (alist-get 'to record) path))))
     (t (equal act action)))))

(defun malebolge-mail--line-status (line acts)
  "Return LINE's status symbol from the act records ACTS.
One of `not_applied', `applied', `failed' or `varied', with
`failed' above `varied' above `applied'; `none' lines have none."
  (let ((action (alist-get 'action line)))
    (unless (equal action "none")
      (let* ((records (malebolge-mail--line-records line acts))
             (latest (mapcar (lambda (message)
                               (malebolge-mail--latest-record
                                (alist-get 'message_id message) records))
                             (alist-get 'messages line))))
        (cond
         ((cl-every #'null latest) 'not_applied)
         ((cl-some (lambda (record)
                     (and record
                          (member (alist-get 'result record)
                                  '("failed" "not_found"))))
                   latest)
          'failed)
         ((cl-every (lambda (record)
                      (and record
                           (equal (alist-get 'result record) "ok")
                           (malebolge-mail--record-matches-p action line record)))
                    latest)
          'applied)
         (t 'varied))))))

;;; Renderer

(defconst malebolge-mail--explanation
  "Agent text is quoted \u27ea\u2026\u27eb. Senders, subjects and dates come from the mail store."
  "The fixed explanation line under a plan's title.")

(defconst malebolge-mail--action-order
  '("delete" "move" "archive" "mark_unread" "mark_read" "unflag" "flag" "none")
  "Risk order of plan lines in the document, riskiest first.")

(defun malebolge-mail--action-rank (action)
  "Return ACTION's position in `malebolge-mail--action-order'."
  (or (cl-position action malebolge-mail--action-order :test #'equal)
      (length malebolge-mail--action-order)))

(defun malebolge-mail--message-withheld-p (message)
  "Non-nil when MESSAGE carries a withheld record."
  (not (eq (alist-get 'withheld message) :null)))

(defun malebolge-mail--withheld-count (line)
  "Return how many of LINE's messages are withheld."
  (cl-count-if #'malebolge-mail--message-withheld-p (alist-get 'messages line)))

(defun malebolge-mail--withheld-string (message)
  "Return MESSAGE's withheld column, untrusted and safe, or empty."
  (let ((withheld (alist-get 'withheld message)))
    (if (eq withheld :null)
        ""
      (concat "\u26a0 "
              (malebolge-mail--untrusted (alist-get 'reason withheld) 255)
              (let ((detail (alist-get 'detail withheld)))
                (if (string-empty-p detail)
                    ""
                  (concat ": " (malebolge-mail--untrusted detail 255))))))))

(defun malebolge-mail--sender-string (from)
  "Return FROM as \"name <email>\", untrusted and safe."
  (if (eq from :null)
      ""
    (let ((name (if (eq (alist-get 'name from) :null)
                    ""
                  (malebolge-mail--untrusted (alist-get 'name from) 128)))
          (email (malebolge-mail--untrusted (alist-get 'email from) 254)))
      (if (string-empty-p name)
          email
        (format "%s <%s>" name email)))))

(defun malebolge-mail--sender-email (message)
  "Return MESSAGE's sender email, raw, or the empty string."
  (let ((from (alist-get 'from message)))
    (if (eq from :null) "" (alist-get 'email from))))

(defun malebolge-mail--subject-display (message)
  "Return MESSAGE's subject after both text rules, or \"(no subject)\"."
  (let* ((subject (alist-get 'subject message))
         (clean (if (stringp subject)
                    (malebolge-mail--untrusted subject 200)
                  "")))
    (if (string-empty-p clean) "(no subject)" clean)))

(defun malebolge-mail--real-group (server path)
  "Return the Gnus group naming IMAP PATH on SERVER."
  (concat "nnimap+" server ":" path))

(defun malebolge-mail--group (message server)
  "Return the Gnus group naming MESSAGE's first mailbox on SERVER."
  (malebolge-mail--real-group server (car (alist-get 'mailboxes message))))

(defun malebolge-mail--link (line-number index message server)
  "Return a subject link for MESSAGE carrying `malebolge-mail-link'.
The target is opaque; the property holds (GROUP . MESSAGE-ID)."
  (propertize
   (org-link-make-string (format "malebolge-mail:%d.%d" line-number index)
                         (malebolge-mail--subject-display message))
   'malebolge-mail-link
   (cons (malebolge-mail--group message server)
         (alist-get 'message_id message))))

(defun malebolge-mail--message-row (line index message server)
  "Return one table row for MESSAGE, the INDEXth message of LINE.
The row holds the withheld reason, the sender, the subject link and
the local date."
  (concat "  | " (malebolge-mail--withheld-string message)
          " | " (malebolge-mail--sender-string (alist-get 'from message))
          " | " (malebolge-mail--link (alist-get 'line line) index message server)
          " | " (malebolge-mail--stamp-display (alist-get 'date message) "%d %b")
          " |\n"))

(defun malebolge-mail--group-row (group)
  "Return one unlinked row for GROUP, a (EMAIL . ENTRIES) pair."
  (let* ((entries (cdr group))
         (first (cdr (car entries)))
         (count (length entries))
         (subjects (mapcar (lambda (entry)
                             (malebolge-mail--subject-display (cdr entry)))
                           entries))
         (shown (cl-subseq subjects 0 (min 2 count)))
         (rest (- count (length shown)))
         (subject-text (concat (mapconcat #'identity shown ", ")
                               (if (> rest 0) (format ", +%d" rest) ""))))
    (concat "  | " (malebolge-mail--sender-string (alist-get 'from first))
            " | \u00d7" (number-to-string count)
            " | " subject-text " |\n")))

(defun malebolge-mail--grouped-rows (line server)
  "Return LINE's rows when it has more than ten messages.
Withheld messages get their own linked row; the rest are grouped by
sender email, most messages first, with no links."
  (let ((messages (alist-get 'messages line))
        (withheld nil)
        (groups nil)
        (index 0))
    (dolist (message messages)
      (setq index (1+ index))
      (if (malebolge-mail--message-withheld-p message)
          (push (malebolge-mail--message-row line index message server) withheld)
        (let* ((email (malebolge-mail--sender-email message))
               (group (assoc email groups)))
          (if group
              (setcdr group (append (cdr group) (list (cons index message))))
            (push (list email (cons index message)) groups)))))
    (setq groups (nreverse groups))
    (let* ((ranked (cl-loop for group in groups
                            for position from 0
                            collect (cons position group)))
           (sorted (sort ranked
                         (lambda (a b)
                           (let ((ca (length (cddr a)))
                                 (cb (length (cddr b))))
                             (if (= ca cb)
                                 (< (car a) (car b))
                               (> ca cb)))))))
      (concat (mapconcat #'identity (nreverse withheld) "")
              (mapconcat (lambda (entry) (malebolge-mail--group-row (cdr entry)))
                         sorted "")))))

(defun malebolge-mail--rows (line server)
  "Return LINE's message rows; group them when there are more than ten."
  (let ((messages (alist-get 'messages line)))
    (if (> (length messages) 10)
        (malebolge-mail--grouped-rows line server)
      (cl-loop for message in messages
               for index from 1
               concat (malebolge-mail--message-row line index message server)))))

(defun malebolge-mail--heading (line acts)
  "Return LINE's heading, carrying `malebolge-mail-line'."
  (let* ((number (alist-get 'line line))
         (action (alist-get 'action line))
         (messages (alist-get 'messages line))
         (count (length messages))
         (withheld (malebolge-mail--withheld-count line))
         (status (malebolge-mail--line-status line acts))
         (path (malebolge-mail--target-path (alist-get 'target line)))
         (text (if (equal action "none")
                   (format "* WITHHELD, no action \u00b7 %d %s (added by malebolge)"
                           count (if (= count 1) "msg" "msgs"))
                 (concat "* " (upcase action)
                         (if path
                             (concat " \u2192 "
                                     (malebolge-mail--untrusted path 255))
                           "")
                         (format " \u00b7 %d %s"
                                 count (if (= count 1) "msg" "msgs"))
                         (if (> withheld 0)
                             (format " \u00b7 \u26a0 %d withheld" withheld)
                           "")
                         (cond ((equal action "flag")
                                " (Gnus also marks it read)")
                               ((equal action "unflag")
                                " (Gnus leaves it unread)")
                               (t ""))
                         (if status (format "  :%s:" status) "")))))
    (propertize text 'malebolge-mail-line number)))

(defun malebolge-mail--rationale (line)
  "Return LINE's quoted rationale line, or the empty string."
  (let ((rationale (alist-get 'rationale line)))
    (if (stringp rationale)
        (concat "  \u27ea" (malebolge-mail--untrusted rationale 500) "\u27eb\n")
      "")))

(defun malebolge-mail--line-block (line acts server)
  "Return LINE's heading, rationale and rows as one string."
  (concat (malebolge-mail--heading line acts)
          "\n"
          (malebolge-mail--rationale line)
          (malebolge-mail--rows line server)))

(defun malebolge-mail--ordered-lines (plan)
  "Return PLAN's lines in risk order, ties in line order."
  (let ((indexed (cl-loop for line in (alist-get 'lines plan)
                          for position from 0
                          collect (cons position line))))
    (mapcar #'cdr
            (sort indexed
                  (lambda (a b)
                    (let ((ra (malebolge-mail--action-rank
                               (alist-get 'action (cdr a))))
                          (rb (malebolge-mail--action-rank
                               (alist-get 'action (cdr b)))))
                      (if (= ra rb)
                          (< (car a) (car b))
                        (< ra rb))))))))

(defun malebolge-mail--title (plan)
  "Return PLAN's title line, every plan string through both text rules."
  (format "Mail plan %s \u00b7 conversation %s \u00b7 %s \u00b7 %d lines \u00b7 %d msgs"
          (malebolge-mail--untrusted (alist-get 'id plan) 255)
          (malebolge-mail--untrusted (alist-get 'conversation plan) 255)
          (malebolge-mail--stamp-display (alist-get 'created_at plan)
                                         "%d %b %H:%M")
          (length (alist-get 'lines plan))
          (cl-loop for line in (alist-get 'lines plan)
                   sum (length (alist-get 'messages line)))))

(defun malebolge-mail--plan-notes (plan)
  "Return the notes under PLAN's title for its withheld counts."
  (let ((missing (alist-get 'withheld_missing plan))
        (overflow (alist-get 'withheld_overflow plan))
        (notes nil))
    (when (and (integerp missing) (> missing 0))
      (push (format (concat "%d withheld message%s could not be included"
                            " (no longer in the mail store, or no usable Message-ID)")
                    missing (if (= missing 1) "" "s"))
            notes))
    (when (and (integerp overflow) (> overflow 0))
      (push (format (concat "%d withheld message%s %s not included"
                            " (the plan's message limit was reached)")
                    overflow (if (= overflow 1) "" "s")
                    (if (= overflow 1) "was" "were"))
            notes))
    (nreverse notes)))

(defun malebolge-mail--render (plan acts server)
  "Render PLAN with act records ACTS for SERVER, as propertized text.
Pure: it reads no buffer and does no I/O.  Every plan-sourced string
goes through both text rules, and only links this function makes
carry `malebolge-mail-link'."
  (concat (malebolge-mail--title plan)
          "\n"
          malebolge-mail--explanation
          "\n"
          (mapconcat (lambda (note) (concat note "\n"))
                     (malebolge-mail--plan-notes plan)
                     "")
          (mapconcat (lambda (line)
                       (malebolge-mail--line-block line acts server))
                     (malebolge-mail--ordered-lines plan)
                     "")))

;;; Mode and commands

(defvar-local malebolge-mail--plan nil
  "The validated plan shown in this buffer.")

(defvar-local malebolge-mail--plan-file nil
  "Absolute name of the file this buffer's plan was read from.")

(defvar malebolge-mail-plan-mode-map
  (let ((map (make-sparse-keymap)))
    (set-keymap-parent map org-mode-map)
    map)
  "Keymap for `malebolge-mail-plan-mode'.")

(defun malebolge-mail--open-at-point ()
  "Follow a renderer-made link at point, refusing anything else.
This runs from `org-open-at-point-functions' before org's own
opening, which it prevents by returning non-nil or signalling."
  (malebolge-mail-follow)
  t)

(define-derived-mode malebolge-mail-plan-mode org-mode "Malebolge-Mail"
  "Major mode for a malebolge mail plan document.
Derived from `org-mode': read-only, visiting no file, following only
the links the renderer made, and never running code or operators'
parent-mode hooks.  The plan and its file are buffer-local in
`malebolge-mail--plan' and `malebolge-mail--plan-file'."
  (setq-local buffer-read-only t)
  (setq-local buffer-file-name nil)
  (setq-local truncate-lines nil)
  (setq-local org-return-follows-link nil)
  (setq-local org-link-elisp-confirm-function #'yes-or-no-p)
  (setq-local org-confirm-babel-evaluate
              (lambda (&rest _) (user-error "No code runs in a mail plan")))
  (setq-local org-pretty-entities nil)
  (setq-local org-hide-emphasis-markers nil)
  (setq-local bidi-paragraph-direction 'left-to-right)
  (setq-local malebolge-mail--plan nil)
  (setq-local malebolge-mail--plan-file nil)
  (add-hook 'org-open-at-point-functions #'malebolge-mail--open-at-point nil t))

(define-key malebolge-mail-plan-mode-map (kbd "C-c C-o") #'malebolge-mail-follow)
(define-key malebolge-mail-plan-mode-map "g" #'malebolge-mail-refresh)
(define-key malebolge-mail-plan-mode-map "d" #'malebolge-mail-dismiss)
(define-key malebolge-mail-plan-mode-map "q" #'quit-window)
(define-key malebolge-mail-plan-mode-map (kbd "RET") #'malebolge-mail-open-line)

(defun malebolge-mail--line-at-point ()
  "Return the `malebolge-mail-line' number of the heading around point."
  (save-excursion
    (when (ignore-errors (org-back-to-heading t))
      (get-text-property (point) 'malebolge-mail-line))))

(defun malebolge-mail--goto-heading (number)
  "Move point to the heading whose `malebolge-mail-line' is NUMBER.
With no such heading, move to the start of the buffer."
  (goto-char (point-min))
  (when number
    (let ((position (point-min))
          (found nil))
      (while (and (not found) (< position (point-max)))
        (if (equal (get-text-property position 'malebolge-mail-line) number)
            (setq found position)
          (setq position (next-single-property-change
                          position 'malebolge-mail-line))))
      (when found
        (goto-char found)))))

(defun malebolge-mail--show (file plan)
  "Show PLAN, read from FILE, in its own buffer and return the buffer."
  (let* ((id (alist-get 'id plan))
         (buffer (get-buffer-create (format "*malebolge-mail-plan %s*" id))))
    (with-current-buffer buffer
      (let ((inhibit-read-only t)
            (org-mode-hook nil)
            (outline-mode-hook nil)
            (text-mode-hook nil))
        (erase-buffer)
        (malebolge-mail-plan-mode)
        (setq-local malebolge-mail--plan plan)
        (setq-local malebolge-mail--plan-file (expand-file-name file))
        (insert (malebolge-mail--render plan
                                        (malebolge-mail--read-acts id)
                                        malebolge-mail-server))
        (goto-char (point-min))
        (set-buffer-modified-p nil)))
    buffer))

(defun malebolge-mail--plan-label (plan)
  "Return PLAN's completion label: created, conversation and counts.
The raw `created_at' keeps its milliseconds, so two plans made in the
same minute still get different labels."
  (format "%s \u00b7 conversation %s \u00b7 %d lines \u00b7 %d msgs"
          (malebolge-mail--untrusted (alist-get 'created_at plan) 255)
          (malebolge-mail--untrusted (alist-get 'conversation plan) 255)
          (length (alist-get 'lines plan))
          (cl-loop for line in (alist-get 'lines plan)
                   sum (length (alist-get 'messages line)))))

(defun malebolge-mail--completion-table (alist)
  "Return a completion table over ALIST that keeps its order."
  (lambda (string predicate action)
    (if (eq action 'metadata)
        '(metadata (display-sort-function . identity)
                   (cycle-sort-function . identity))
      (complete-with-action action alist string predicate))))

(defun malebolge-mail--choose-plan (plans)
  "Prompt for one of PLANS, newest first, and return its entry."
  (let* ((choices (mapcar (lambda (entry)
                            (cons (malebolge-mail--plan-label (cdr entry)) entry))
                          plans))
         (answer (completing-read "Mail plan: "
                                  (malebolge-mail--completion-table choices)
                                  nil t)))
    (cdr (assoc answer choices))))

(defun malebolge-mail--without-dismissed-plans (plans)
  "Return PLANS that have no dismissed act record, reading the log once."
  (let ((dismissed (malebolge-mail--dismissed-plan-ids)))
    (cl-remove-if (lambda (entry)
                    (member (alist-get 'id (cdr entry)) dismissed))
                  plans)))

;;;###autoload
(defun malebolge-mail-plan (&optional arg)
  "Open the newest valid mail plan, or choose one with prefix ARG.
Plans with a dismissed act record are offered nowhere.  The plans
directory must be set in `malebolge-mail-plans-directory' and the act
directory in `malebolge-mail-acts-directory'; an unset value is a
`user-error' naming that variable."
  (interactive "P")
  (let* ((directory (malebolge-mail--plans-directory))
         (plans (malebolge-mail--without-dismissed-plans
                 (malebolge-mail--valid-plans directory))))
    (unless plans
      (user-error "No valid mail plans in %s" directory))
    (let ((entry (if arg
                     (malebolge-mail--choose-plan plans)
                   (car plans))))
      (pop-to-buffer (malebolge-mail--show (car entry) (cdr entry))))))

(defun malebolge-mail-follow ()
  "Follow the renderer-made link at point.
Anything without the `malebolge-mail-link' property is refused:
org never follows plan text.  Mouse clicks reach this through
`org-open-at-mouse' and `org-open-at-point-functions'."
  (interactive)
  (let ((link (get-text-property (point) 'malebolge-mail-link)))
    (unless link
      (user-error "No malebolge mail link at point"))
    (require 'ol-gnus)
    (org-gnus-follow-link (car link) (cdr link))))

(defun malebolge-mail-refresh ()
  "Re-read the act log and re-render, keeping point on its line."
  (interactive)
  (let ((plan malebolge-mail--plan)
        (number (malebolge-mail--line-at-point)))
    (unless plan
      (user-error "No malebolge mail plan in this buffer"))
    (let ((inhibit-read-only t)
          (id (alist-get 'id plan)))
      (erase-buffer)
      (insert (malebolge-mail--render plan
                                      (malebolge-mail--read-acts id)
                                      malebolge-mail-server))
      (set-buffer-modified-p nil))
    (malebolge-mail--goto-heading number)))

(defun malebolge-mail-dismiss ()
  "Dismiss this plan: after confirmation, log a dismissed act record.
The act record is appended to the act log in
`malebolge-mail-acts-directory' and, if that succeeds, the buffer is
killed.  Nothing in the plans directory is moved, renamed or
created."
  (interactive)
  (malebolge-mail--acts-directory)
  (let ((plan malebolge-mail--plan))
    (unless plan
      (user-error "No malebolge mail plan in this buffer"))
    (let ((id (alist-get 'id plan)))
      (when (y-or-n-p (format "Dismiss mail plan %s? " id))
        (when (malebolge-mail--append-act
               (malebolge-mail--act-record id nil nil "dismissed" nil nil "ok"
                                           "malebolge" (malebolge-mail--now)))
          (kill-buffer (current-buffer)))))))

;;; Gnus: staging a plan line, capturing acts
;;
;; A plan line is opened as an ephemeral nnselect group that searches the
;; line's messages by exact Message-ID.  The articles that are provably the
;; snapshot's messages are "staged": the line's action is marked on them
;; (nothing is applied; the operator uses stock Gnus keys, or `B M').  Acts
;; the operator then performs are logged by two capture points, and neither
;; may ever signal: an error there would abort the operator's Gnus move or
;; push.

(cl-defstruct (malebolge-mail--found
               (:type list) (:copier nil)
               (:constructor malebolge-mail--found-make
                             (article message-id group uid)))
  "An article of the search summary: Gnus number, Message-ID (no brackets),
real group and UID in it."
  article message-id group uid)

(cl-defstruct (malebolge-mail--entry
               (:type list) (:copier nil)
               (:constructor malebolge-mail--entry-make
                             (message-id article group uid)))
  "A staged article: the line's MESSAGE-ID, the Gnus ARTICLE number in the
staged summary, and its real GROUP and UID."
  message-id article group uid)

(cl-defstruct (malebolge-mail--stage
               (:type list) (:copier nil)
               (:constructor malebolge-mail--stage-make (plan-id line entries)))
  "A staged plan line: the PLAN-ID, the validated LINE and its ENTRIES."
  plan-id line entries)

(defvar malebolge-mail--staged nil
  "Alist from a staged summary's group name to its `malebolge-mail--stage'.
An entry lives as long as its summary; opening the line again while
that summary is live switches to it, and only a new summary replaces
the entry.  It lasts the session.")

(defvar malebolge-mail--via nil
  "\"malebolge\" while `malebolge-mail-move' runs, else nil.
Records say via \"malebolge\" then and via \"gnus\" otherwise.")

(defvar malebolge-mail--moved nil
  "Articles the move hook logged ok during the running `malebolge-mail-move'.")

(defvar malebolge-mail--pushing nil
  "The nnselect group whose marks `nnselect-push-info' is pushing, or nil.")

;;;; Pure

(defun malebolge-mail--query (message-ids)
  "Return the raw IMAP query matching any of MESSAGE-IDS exactly.
N ids give N-1 leading \"OR \" and N `HEADER Message-ID' terms.  Ids are
sender-chosen, so each is re-checked here and an unusable id (or none)
is an `error'."
  (unless message-ids
    (error "No Message-IDs to search for"))
  (dolist (id message-ids)
    (unless (malebolge-mail--message-id-p id)
      (error "Unusable Message-ID: %S" id)))
  (concat (apply #'concat (make-list (1- (length message-ids)) "OR "))
          (mapconcat (lambda (id) (format "HEADER Message-ID \"<%s>\"" id))
                     message-ids " ")))

(defun malebolge-mail--snapshot-groups (message server)
  "Return the Gnus groups of MESSAGE's snapshot mailboxes on SERVER."
  (mapcar (lambda (path) (malebolge-mail--real-group server path))
          (alist-get 'mailboxes message)))

(defun malebolge-mail--group-spec (line server)
  "Return the nnselect search group spec for LINE's messages on SERVER.
It lists the union of their snapshot groups, first seen first."
  (list (cons (concat "nnimap:" server)
              (cl-remove-duplicates
               (cl-mapcan (lambda (message)
                            (malebolge-mail--snapshot-groups message server))
                          (alist-get 'messages line))
               :test #'equal :from-end t))))

(defun malebolge-mail--stageable-p (found matches snapshot)
  "Non-nil when FOUND may be staged.
It must be in a SNAPSHOT group and the only one of MATCHES there."
  (let ((group (malebolge-mail--found-group found)))
    (and (member group snapshot)
         (= 1 (cl-count group matches
                        :key #'malebolge-mail--found-group :test #'equal)))))

(defun malebolge-mail--classify (line articles server)
  "Sort ARTICLES (`malebolge-mail--found' each) against LINE's messages.
Message-IDs match exactly.  Return a plist: `:staged' entries (see
`malebolge-mail--entry-make'); `:ambiguous' article numbers, which match
but are not staged; `:shown' the numbers of every matching article; and
`:not-found' the Message-IDs of messages with no matching article."
  (let (staged ambiguous shown not-found)
    (dolist (message (alist-get 'messages line))
      (let* ((id (alist-get 'message_id message))
             (matches (cl-remove-if-not
                       (lambda (found)
                         (equal (malebolge-mail--found-message-id found) id))
                       articles))
             (snapshot (malebolge-mail--snapshot-groups message server)))
        (unless matches
          (push id not-found))
        (dolist (found matches)
          (push (malebolge-mail--found-article found) shown)
          (if (malebolge-mail--stageable-p found matches snapshot)
              (push (malebolge-mail--entry-make
                     id
                     (malebolge-mail--found-article found)
                     (malebolge-mail--found-group found)
                     (malebolge-mail--found-uid found))
                    staged)
            (push (malebolge-mail--found-article found) ambiguous)))))
    (list :staged (nreverse staged) :ambiguous (nreverse ambiguous)
          :shown (nreverse shown) :not-found (nreverse not-found))))

(defconst malebolge-mail--mark-acts
  '(((read . add) . "mark_read") ((read . del) . "mark_unread")
    ((tick . add) . "flag") ((tick . del) . "unflag"))
  "Act for a (MARK . HOW) of a `gnus-request-set-mark' delta.")

(defun malebolge-mail--set-mark-acts (action)
  "Return the (UID . ACT) pairs of a `gnus-request-set-mark' ACTION.
ACTION is a list of (RANGE add|del|set MARKS); `set' and marks other
than read and tick give nothing."
  (let (acts)
    (dolist (delta action)
      (pcase delta
        (`(,range ,how ,marks)
         (dolist (mark marks)
           (when-let* ((act (alist-get (cons mark how) malebolge-mail--mark-acts
                                       nil nil #'equal)))
             (dolist (uid (range-uncompress range))
               (push (cons uid act) acts)))))))
    (nreverse acts)))

(defun malebolge-mail--group-path (group)
  "Return the text of GROUP after its method prefix, or nil."
  (when-let* (((stringp group))
              (colon (string-search ":" group)))
    (substring group (1+ colon))))

(defun malebolge-mail--stage-entry (stage article)
  "Return STAGE's entry for ARTICLE, or nil."
  (cl-find article (malebolge-mail--stage-entries stage)
           :key #'malebolge-mail--entry-article))

(defun malebolge-mail--staged-line-format (format)
  "Return summary line FORMAT with the staged-action column \" %uM\".
The column goes last, so it shifts no mark column Gnus computed."
  (if (string-suffix-p "\n" format)
      (concat (substring format 0 -1) " %uM\n")
    (concat format " %uM")))

(defun malebolge-mail--staged-label (line)
  "Return the short upper-case staged action for LINE, with its target."
  (let ((path (malebolge-mail--target-path (alist-get 'target line))))
    (concat (upcase (string-remove-prefix "mark_" (alist-get 'action line)))
            (if path
                (concat "→" (malebolge-mail--foreign-line path 255))
              ""))))

;;;; Logging

(defun malebolge-mail--log (stage message-id act from to result via)
  "Append an act record for MESSAGE-ID on STAGE's plan and line."
  (malebolge-mail--append-act
   (malebolge-mail--act-record
    (malebolge-mail--stage-plan-id stage)
    (alist-get 'line (malebolge-mail--stage-line stage))
    message-id act from to result via (malebolge-mail--now))))

(defun malebolge-mail--log-entry (stage entry act to result)
  "Log ACT on staged ENTRY, from its real path to path TO, with RESULT.
The via is `malebolge-mail--via', else \"gnus\"."
  (malebolge-mail--log stage (malebolge-mail--entry-message-id entry) act
                       (malebolge-mail--group-path
                        (malebolge-mail--entry-group entry))
                       to result (or malebolge-mail--via "gnus")))

(defun malebolge-mail--log-not-found (stage message-ids)
  "Log `not_found' for each of MESSAGE-IDS of STAGE's line.
The act is the line's action, `move' for archive and delete."
  (let* ((line (malebolge-mail--stage-line stage))
         (action (alist-get 'action line)))
    (dolist (id message-ids)
      (malebolge-mail--log
       stage id (if (member action malebolge-mail--move-actions) "move" action)
       nil (malebolge-mail--target-path (alist-get 'target line))
       "not_found" "malebolge"))))

;;;; Capture

(defmacro malebolge-mail--never-signal (&rest body)
  "Run BODY, turning any error into a `display-warning'.
Capture runs inside Gnus's move and push, which an error would abort."
  (declare (indent 0) (debug t))
  `(condition-case err
       (progn ,@body)
     (error
      (display-warning
       'malebolge-mail
       (format "Could not capture a mail act: %s" (error-message-string err))
       :warning))))

(defun malebolge-mail--on-move (action header from to _method)
  "Log an ok `move' when ACTION moved a staged article out of group FROM.
This is a `gnus-summary-article-move-hook' function; HEADER is the
article's, TO the group it went to."
  (malebolge-mail--never-signal
    (when-let* (((eq action 'move))
                (stage (cdr (assoc from malebolge-mail--staged)))
                (article (mail-header-number header))
                (entry (malebolge-mail--stage-entry stage article)))
      (malebolge-mail--log-entry stage entry "move"
                                 (malebolge-mail--group-path to) "ok")
      (when malebolge-mail--via
        (push article malebolge-mail--moved)))))

(defun malebolge-mail--bind-pushing (push-info group)
  "Call PUSH-INFO on GROUP with `malebolge-mail--pushing' bound to GROUP.
Around advice for `nnselect-push-info'."
  (let ((malebolge-mail--pushing group))
    (funcall push-info group)))

(defun malebolge-mail--on-set-mark (group action)
  "Log the marks of ACTION set on GROUP for staged articles being pushed.
After advice for `gnus-request-set-mark'; it only acts inside
`nnselect-push-info' of a staged group."
  (malebolge-mail--never-signal
    (when-let* ((stage (and malebolge-mail--pushing
                            (cdr (assoc malebolge-mail--pushing
                                        malebolge-mail--staged)))))
      (pcase-dolist (`(,uid . ,act) (malebolge-mail--set-mark-acts action))
        (dolist (entry (malebolge-mail--stage-entries stage))
          (when (and (equal (malebolge-mail--entry-group entry) group)
                     (eql (malebolge-mail--entry-uid entry) uid))
            (malebolge-mail--log-entry stage entry act nil "ok")))))))

(defun malebolge-mail--install-capture ()
  "Install the move hook and the push and set-mark advice, once."
  (add-hook 'gnus-summary-article-move-hook #'malebolge-mail--on-move)
  (advice-add 'nnselect-push-info :around #'malebolge-mail--bind-pushing)
  (advice-add 'gnus-request-set-mark :after #'malebolge-mail--on-set-mark))

;;;; Staged summaries

(defun gnus-user-format-function-M (header)
  "Gnus `%uM' summary column: the staged action of HEADER's article, or \"\".
The name is Gnus's convention for the user format character M."
  (or (when-let* ((stage (cdr (assoc gnus-newsgroup-name malebolge-mail--staged)))
                  ((malebolge-mail--stage-entry
                    stage (mail-header-number header))))
        (malebolge-mail--staged-label (malebolge-mail--stage-line stage)))
      ""))

(defvar-keymap malebolge-mail-staged-mode-map
  :doc "Keymap for `malebolge-mail-staged-mode'."
  "B M" #'malebolge-mail-move)

(define-minor-mode malebolge-mail-staged-mode
  "Minor mode of a summary that stages a mail plan line.
It binds \\`B M' to `malebolge-mail-move'."
  :lighter " Staged"
  :keymap malebolge-mail-staged-mode-map)

(defun malebolge-mail--require-gnus ()
  "Load the Gnus libraries the commands call; refuse unless Gnus runs.
Gnus is never started from here."
  (require 'gnus-util)
  (unless (gnus-alive-p)
    (user-error "Start Gnus first (M-x gnus), then open the plan line"))
  (require 'gnus-sum)
  (require 'gnus-search)
  (require 'nnselect))

(defun malebolge-mail--group-parameters (line)
  "Return the ephemeral group parameters searching LINE's messages.
The summary line format is evaluated by Gnus, so it is built from the
operator's own format only, never from plan text; the staged label is
appended to it (see `malebolge-mail--staged-line-format')."
  (let ((query (malebolge-mail--query
                (mapcar (lambda (message) (alist-get 'message_id message))
                        (alist-get 'messages line))))
        (groups (malebolge-mail--group-spec line malebolge-mail-server)))
    (list (cons 'nnselect-specs
                (list (cons 'nnselect-function 'gnus-search-run-query)
                      (cons 'nnselect-args
                            (list (cons 'search-query-spec
                                        (list (cons 'query query)))
                                  (cons 'search-group-spec groups)))))
          (cons 'nnselect-artlist nil)
          (list 'gnus-summary-line-format
                (malebolge-mail--staged-line-format
                 gnus-summary-line-format)))))

(defun malebolge-mail--found-articles ()
  "Return a `malebolge-mail--found' for each article of the current summary."
  (cl-loop for article in gnus-newsgroup-articles
           for data = (gnus-data-find article)
           when data
           collect (malebolge-mail--found-make
                    article
                    (string-remove-suffix
                     ">" (string-remove-prefix
                          "<" (or (mail-header-id (gnus-data-header data))
                                  "")))
                    (nnselect-article-group article)
                    (nnselect-article-number article))))

(defun malebolge-mail--stage-mark (action article)
  "Stage ACTION on ARTICLE in the current summary, applying nothing."
  (pcase action
    ("mark_read" (gnus-summary-mark-article article gnus-del-mark t))
    ((or "mark_unread" "unflag")
     (gnus-summary-mark-article article gnus-unread-mark t))
    ("flag" (gnus-summary-mark-article article gnus-ticked-mark t))
    ((pred (lambda (name) (member name malebolge-mail--move-actions)))
     (gnus-summary-set-process-mark article))))

(defun malebolge-mail--live-summary (plan-id number)
  "Return the live summary buffer staging NUMBER of plan PLAN-ID, or nil."
  (cl-loop for (group . stage) in malebolge-mail--staged
           when (and (equal (malebolge-mail--stage-plan-id stage) plan-id)
                     (equal (alist-get 'line (malebolge-mail--stage-line stage))
                            number))
           return (get-buffer (gnus-summary-buffer-name group))))

(defun malebolge-mail--open-stage (plan-id line)
  "Open LINE of plan PLAN-ID as a staged summary and log what is missing."
  (let* ((group (gnus-group-read-ephemeral-group
                 (format "malebolge-%s-%d" plan-id (alist-get 'line line))
                 (list 'nnselect "nnselect") nil nil nil nil
                 (malebolge-mail--group-parameters line)))
         (result (malebolge-mail--classify
                  line (and group (malebolge-mail--found-articles))
                  malebolge-mail-server))
         (stage (malebolge-mail--stage-make
                 plan-id line (plist-get result :staged))))
    (when group
      (setf (alist-get group malebolge-mail--staged nil nil #'equal) stage)
      (gnus-summary-limit (plist-get result :shown))
      (dolist (entry (malebolge-mail--stage-entries stage))
        (malebolge-mail--stage-mark (alist-get 'action line)
                                    (malebolge-mail--entry-article entry)))
      (malebolge-mail-staged-mode 1))
    (malebolge-mail--log-not-found stage (plist-get result :not-found))
    (message "malebolge-mail: %d not found, %d ambiguous (shown, not staged)"
             (length (plist-get result :not-found))
             (length (plist-get result :ambiguous)))))

(defun malebolge-mail--plan-line (plan number)
  "Return PLAN's line numbered NUMBER, or nil."
  (cl-find number (alist-get 'lines plan)
           :key (lambda (line) (alist-get 'line line))))

;;;###autoload
(defun malebolge-mail-open-line ()
  "Stage the plan line at point in a Gnus summary of its messages.
Gnus must already be running.  The line's action is marked, not applied.
A line whose staged summary is still live is only switched to."
  (interactive)
  (malebolge-mail--acts-directory)
  (let* ((plan (or malebolge-mail--plan
                   (user-error "No malebolge mail plan in this buffer")))
         (line (malebolge-mail--plan-line plan (malebolge-mail--line-at-point))))
    (unless line
      (user-error "Point is not on a plan line"))
    (malebolge-mail--require-gnus)
    (malebolge-mail--install-capture)
    (let ((id (alist-get 'id plan)))
      (if-let* ((summary (malebolge-mail--live-summary
                          id (alist-get 'line line))))
          (progn
            (pop-to-buffer-same-window summary)
            (message "malebolge-mail: line %s is already staged; quit its summary to stage again"
                     (alist-get 'line line)))
        (malebolge-mail--open-stage id line)))))

(defun malebolge-mail-move ()
  "Move the process-marked articles of the staged line to its target.
Only in a staged move, archive or delete summary.  Each article is
logged by the move hook (ok); those Gnus did not move are logged failed."
  (interactive)
  (malebolge-mail--acts-directory)
  (let* ((stage (cdr (assoc gnus-newsgroup-name malebolge-mail--staged)))
         (path (and stage
                    (malebolge-mail--target-path
                     (alist-get 'target (malebolge-mail--stage-line stage))))))
    (unless path
      (user-error "This is not a staged move, archive or delete summary"))
    (unless gnus-newsgroup-processable
      (user-error "Process-mark the articles to move first"))
    (let ((target (malebolge-mail--real-group malebolge-mail-server path)))
      (unless (gnus-activate-group target)
        (user-error "Gnus cannot open the target group %s" target))
      (let ((entries (cl-remove-if-not
                      (lambda (entry)
                        (memq (malebolge-mail--entry-article entry)
                              gnus-newsgroup-processable))
                      (malebolge-mail--stage-entries stage)))
            (malebolge-mail--via "malebolge")
            (malebolge-mail--moved nil))
        (unwind-protect
            (gnus-summary-move-article nil target)
          (dolist (entry entries)
            (unless (memq (malebolge-mail--entry-article entry)
                          malebolge-mail--moved)
              (malebolge-mail--log-entry stage entry "move" path "failed"))))))))

(provide 'malebolge-mail)

;;; malebolge-mail.el ends here
