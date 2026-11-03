;;; malebolge-mail-ert.el --- ERT suite for the mail plan client -*- lexical-binding: t; -*-

;;; Commentary:

;; Headless tests for `emacs/malebolge-mail.el' (SL-012 PHASE-05): the shared
;; text rules, the org rule, the validating reader, the renderer, the plan
;; mode and its commands, the act log, and line status.
;;
;; Run with:
;;
;;   emacs --batch -Q -L emacs -l ert -l test/malebolge-mail-ert.el \
;;         -f ert-run-tests-batch-and-exit
;;
;; or `just ert'.
;;
;; No Gnus: `ol-gnus' is provided below, so the follow command's `require'
;; is a no-op, and `org-gnus-follow-link' is stubbed per test.
;;
;; ASSUMED API (PHASE-05; the implementation must provide these names):
;;
;; - `malebolge-mail-plans-directory' (no default) and `malebolge-mail-server'
;;   ("fastmail"); `malebolge-mail--plans-directory'.
;; - `malebolge-mail--read-json', `malebolge-mail--foreign-line',
;;   `malebolge-mail--message-id-p', `malebolge-mail--org-safe',
;;   `malebolge-mail--untrusted', `malebolge-mail--imap-path-p'.
;; - `malebolge-mail-invalid-plan' plus `malebolge-mail--plan-of',
;;   `malebolge-mail--read-plan', `malebolge-mail--plan-files',
;;   `malebolge-mail--valid-plans'.
;; - `malebolge-mail-acts-directory' (Emacs-owned, never in the plans
;;   directory) and `malebolge-mail--acts-directory'.
;; - `malebolge-mail--act-record', `malebolge-mail--now',
;;   `malebolge-mail--acts-file', `malebolge-mail--append-act',
;;   `malebolge-mail--read-acts', `malebolge-mail--read-act-log',
;;   `malebolge-mail--dismissed-plan-ids', `malebolge-mail--line-status'.
;; - `malebolge-mail--render', `malebolge-mail-plan-mode',
;;   `malebolge-mail--show', `malebolge-mail-plan', `malebolge-mail-follow',
;;   `malebolge-mail-refresh', `malebolge-mail-dismiss'.
;;
;; The suite asserts structure, counts, properties and ids, never prose.

;;; Code:

(require 'ert)
(require 'cl-lib)
(require 'json)
(require 'subr-x)

(let ((here (file-name-directory (or load-file-name buffer-file-name))))
  (load (expand-file-name "../emacs/malebolge-mail.el" here) nil t))

;; `malebolge-mail-follow' requires this feature immediately before it calls
;; `org-gnus-follow-link'.  Providing it keeps Gnus out of the test run.
(provide 'ol-gnus)

;; Declared special so binding them is dynamic even before (or without) the
;; module under test loading; the missing functions then fail the test.
(defvar malebolge-mail-plans-directory)
(defvar malebolge-mail-acts-directory)
(defvar malebolge-mail-server)
(defvar malebolge-mail--plan)
(defvar malebolge-mail--plan-file)

;;; Fixtures and helpers

(defconst malebolge-mail-test--directory
  (file-name-directory (or load-file-name buffer-file-name))
  "Directory holding this test file.")

(defconst malebolge-mail-test--fixture-directory
  (expand-file-name "fixtures" malebolge-mail-test--directory)
  "Directory holding the JSON fixtures.")

(defun malebolge-mail-test--fixture (name)
  "Absolute path of fixture NAME under test/fixtures."
  (expand-file-name name malebolge-mail-test--fixture-directory))

(defun malebolge-mail-test--parse-json-file (file)
  "Parse FILE as JSON with the pinned representation."
  (with-temp-buffer
    (insert-file-contents file)
    (goto-char (point-min))
    (json-parse-buffer :object-type 'alist :array-type 'list
                       :null-object :null :false-object :false)))

(defun malebolge-mail-test--parse-json-line (line)
  "Parse one JSON LINE as the pinned representation."
  (json-parse-string line :object-type 'alist :array-type 'list
                     :null-object :null :false-object :false))

(defun malebolge-mail-test--rules ()
  "The shared rule cases from text-rules.json, parsed in the test."
  (malebolge-mail-test--parse-json-file
   (malebolge-mail-test--fixture "text-rules.json")))

(defun malebolge-mail-test--golden ()
  "A fresh copy of the golden plan the daemon writes (basic.json)."
  (malebolge-mail--read-json
   (malebolge-mail-test--fixture "mail-plans/basic.json")))

(defun malebolge-mail-test--plan-with (id conversation created-at)
  "Golden plan carrying ID, CONVERSATION and CREATED-AT."
  (let ((plan (malebolge-mail-test--golden)))
    (setf (alist-get 'id plan) id)
    (setf (alist-get 'conversation plan) conversation)
    (setf (alist-get 'created_at plan) created-at)
    plan))

(defun malebolge-mail-test--plan-line (plan number)
  "PLAN's line alist whose `line' is NUMBER."
  (cl-find number (alist-get 'lines plan)
           :key (lambda (line) (alist-get 'line line))
           :test #'equal))

(defun malebolge-mail-test--json-value (value)
  "VALUE with array lists turned into vectors, for `json-serialize'.
`json-serialize' cannot tell a list of alists (an array of objects) from an
object, so the test hands it vectors for every array."
  (cond
   ((and (consp value) (consp (car value)) (symbolp (caar value)))
    (mapcar (lambda (pair)
              (cons (car pair) (malebolge-mail-test--json-value (cdr pair))))
            value))
   ((and (listp value) value)
    (vconcat (mapcar #'malebolge-mail-test--json-value value)))
   (t value)))

(defun malebolge-mail-test--serialize (object)
  "Serialize OBJECT as plan JSON."
  (json-serialize (malebolge-mail-test--json-value object)))

(defun malebolge-mail-test--write-text (file text)
  "Write TEXT to FILE and return FILE."
  (with-temp-buffer
    (insert text)
    (write-region (point-min) (point-max) file nil 'silent))
  file)

(defun malebolge-mail-test--plan-file (dir plan)
  "Path of PLAN's file under DIR (`<id>.json')."
  (expand-file-name (concat (alist-get 'id plan) ".json") dir))

(defun malebolge-mail-test--write-plan (dir plan)
  "Write PLAN as JSON to DIR and return its path."
  (malebolge-mail-test--write-text (malebolge-mail-test--plan-file dir plan)
                                   (malebolge-mail-test--serialize plan)))

(defmacro malebolge-mail-test--with-plans-dir (dir &rest body)
  "Run BODY with DIR a fresh temp directory bound as the plans directory.
`malebolge-mail-acts-directory' is bound to a second fresh temp directory,
so the act log lives outside the plans directory."
  (declare (indent 1) (debug t))
  (let ((acts (make-symbol "--acts-dir")))
    `(let ((,dir (make-temp-file "malebolge-mail-test-" t))
           (,acts (make-temp-file "malebolge-mail-test-acts-" t)))
       (unwind-protect
           (let ((malebolge-mail-plans-directory ,dir)
                 (malebolge-mail-acts-directory ,acts))
             ,@body)
         (ignore-errors (delete-directory ,dir t))
         (ignore-errors (delete-directory ,acts t))))))

(defun malebolge-mail-test--acts-file ()
  "Path of `acts.jsonl' in the bound acts directory."
  (expand-file-name "acts.jsonl" malebolge-mail-acts-directory))

(defun malebolge-mail-test--expect-invalid (plan file)
  "Assert `malebolge-mail--plan-of' refuses PLAN, naming FILE."
  (let ((err (should-error (malebolge-mail--plan-of plan file)
                           :type 'malebolge-mail-invalid-plan)))
    (should (equal (cadr err) (expand-file-name file)))
    (should (stringp (nth 2 err)))))

(defun malebolge-mail-test--message (id message-id from-name from-email subject
                                        &optional withheld)
  "A message alist for the grouping variants."
  (list (cons 'id id)
        (cons 'message_id message-id)
        (cons 'mailboxes (list "INBOX"))
        (cons 'seen :false)
        (cons 'flagged :false)
        (cons 'withheld (or withheld :null))
        (cons 'from (if from-email
                        (list (cons 'name from-name)
                              (cons 'email from-email))
                      :null))
        (cons 'subject subject)
        (cons 'date "2026-10-28T09:12:00Z")))

(defun malebolge-mail-test--rec (line message-id act to result)
  "An act record for line-status tests."
  (list (cons 'version 1)
        (cons 'time "2026-10-30T14:20:03.120Z")
        (cons 'plan "PLAN-20261030T140512345Z")
        (cons 'line line)
        (cons 'message_id message-id)
        (cons 'act act)
        (cons 'from "INBOX")
        (cons 'to to)
        (cons 'result result)
        (cons 'via "malebolge")))

(defun malebolge-mail-test--status (line records)
  "Line status of LINE over RECORDS."
  (malebolge-mail--line-status line records))

(defun malebolge-mail-test--runs (text property)
  "List of (START END TEXT VALUE) runs of PROPERTY in TEXT."
  (let ((pos 0) (length (length text)) runs)
    (while (< pos length)
      (let* ((next (or (next-single-property-change pos property text) length))
             (value (get-text-property pos property text)))
        (when value
          (push (list pos next (substring text pos next) value) runs))
        (setq pos next)))
    (nreverse runs)))

(defun malebolge-mail-test--heading-runs (text)
  "Runs of `malebolge-mail-line' in rendered TEXT."
  (malebolge-mail-test--runs text 'malebolge-mail-line))

(defun malebolge-mail-test--heading (text line)
  "Rendered heading of LINE in TEXT, or nil."
  (let ((run (cl-find line (malebolge-mail-test--heading-runs text)
                      :key (lambda (r) (nth 3 r)) :test #'equal)))
    (and run (nth 2 run))))

(defun malebolge-mail-test--section (text line)
  "Substring of TEXT from LINE's heading to the next heading."
  (let* ((runs (malebolge-mail-test--heading-runs text))
         (run (cl-find line runs :key (lambda (r) (nth 3 r)) :test #'equal)))
    (unless run
      (error "No rendered heading for line %s" line))
    (let* ((start (nth 0 run))
           (next (cl-find-if (lambda (r) (> (nth 0 r) start)) runs))
           (end (if next (nth 0 next) (length text))))
      (substring text start end))))

(defun malebolge-mail-test--header-region (text)
  "TEXT before its first heading."
  (let ((runs (malebolge-mail-test--heading-runs text)))
    (if runs (substring text 0 (nth 0 (car runs))) text)))

(defun malebolge-mail-test--line-count (text)
  "Number of non-empty lines in TEXT."
  (length (cl-remove-if #'string-empty-p
                        (split-string (string-trim text) "\n"))))

(defun malebolge-mail-test--file-lines (file)
  "Non-empty lines of FILE, or nil when it does not exist."
  (when (file-exists-p file)
    (with-temp-buffer
      (insert-file-contents file)
      (goto-char (point-min))
      (let (lines)
        (while (not (eobp))
          (let ((line (buffer-substring-no-properties
                       (line-beginning-position) (line-end-position))))
            (unless (string-empty-p (string-trim line))
              (push line lines)))
          (forward-line 1))
        (nreverse lines)))))

(defun malebolge-mail-test--buffer-runs (property)
  "Runs of PROPERTY in the current buffer, as (START END TEXT VALUE)."
  (let ((pos (point-min)) runs)
    (while (< pos (point-max))
      (let* ((next (or (next-single-property-change pos property)
                       (point-max)))
             (value (get-text-property pos property)))
        (when value
          (push (list pos next (buffer-substring-no-properties pos next) value)
                runs))
        (setq pos next)))
    (nreverse runs)))

(defun malebolge-mail-test--buffer-heading (line)
  "Cons of start position and text of the heading for LINE."
  (let ((run (cl-find line (malebolge-mail-test--buffer-runs
                            'malebolge-mail-line)
                      :key (lambda (r) (nth 3 r)) :test #'equal)))
    (and run (cons (nth 0 run) (nth 2 run)))))

(defun malebolge-mail-test--first-link-position ()
  "Position of the first character carrying `malebolge-mail-link'."
  (let ((pos (point-min)) found)
    (while (and (< pos (point-max)) (not found))
      (if (get-text-property pos 'malebolge-mail-link)
          (setq found pos)
        (setq pos (or (next-single-property-change pos 'malebolge-mail-link)
                      (point-max)))))
    found))

(defun malebolge-mail-test--completions (collection)
  "Candidate strings of COLLECTION in order."
  (all-completions "" collection))

;;; VT-1: the shared text rules and the org rule

(ert-deftest malebolge-mail-foreign-line-cases-fixture ()
  "Every `foreign_line' case of text-rules.json."
  (let ((cases (alist-get 'foreign_line (malebolge-mail-test--rules))))
    (should cases)
    (cl-loop for case in cases
             for index from 0
             do (ert-info ((format "foreign_line case %d" index))
                  (should (equal (malebolge-mail--foreign-line
                                  (alist-get 'input case)
                                  (alist-get 'max case))
                                 (alist-get 'output case)))))))

(ert-deftest malebolge-mail-message-id-p-cases-fixture ()
  "Every `message_id' case of text-rules.json."
  (let ((cases (alist-get 'message_id (malebolge-mail-test--rules))))
    (should cases)
    (cl-loop for case in cases
             for index from 0
             do (ert-info ((format "message_id case %d" index))
                  (let ((id (alist-get 'input case)))
                    (if (eq (alist-get 'usable case) t)
                        (should (malebolge-mail--message-id-p id))
                      (should-not (malebolge-mail--message-id-p id))))))))

(ert-deftest malebolge-mail-org-safe-substitutions ()
  "Brackets, pipes and a leading heading marker are neutralised."
  (let ((value (malebolge-mail--org-safe "[[elisp:(x)]]")))
    (should-not (string-match-p "\\[\\[" value))
    (should-not (string-match-p "]]" value))
    (should (string-match-p "\\[ \\[" value))
    (should (string-match-p "] ]" value)))
  (let ((value (malebolge-mail--org-safe "a]]]")))
    (should-not (string-match-p "]]" value)))
  (let ((value (malebolge-mail--org-safe "[[[")))
    (should-not (string-match-p "\\[\\[" value)))
  (should (equal (malebolge-mail--org-safe "a|b") "a¦b"))
  (should (equal (malebolge-mail--org-safe "* heading") " * heading"))
  (should (equal (malebolge-mail--org-safe "#+BEGIN_SRC") " #+BEGIN_SRC"))
  (should (equal (malebolge-mail--org-safe "a * b") "a * b")))

(ert-deftest malebolge-mail-imap-path-p-rule ()
  "Path rule: 1..255 printable path characters, no quote or backslash."
  (dolist (path '("INBOX" "deduction/fy15" "tax invoice"))
    (should (malebolge-mail--imap-path-p path)))
  (dolist (path (list "" (make-string 256 ?a) "a\"b" "a\\b" "a\nb"))
    (should-not (malebolge-mail--imap-path-p path))))

;;; VT-2: the validating reader

(ert-deftest malebolge-mail-plan-of-accepts-golden ()
  "The golden plan reads as itself from `<dir>/<id>.json'."
  (malebolge-mail-test--with-plans-dir dir
    (let* ((plan (malebolge-mail-test--golden))
           (file (malebolge-mail-test--plan-file dir plan)))
      (should (equal (malebolge-mail--plan-of plan file) plan))
      (malebolge-mail-test--write-plan dir plan)
      (should (equal (malebolge-mail--read-plan file) plan)))))

(ert-deftest malebolge-mail-plan-of-refuses-wrong-format-and-version ()
  "Format must be `malebolge-mail-plan' and version the integer 1."
  (malebolge-mail-test--with-plans-dir dir
    (let ((plan (malebolge-mail-test--golden)))
      (setf (alist-get 'format plan) "malebolge-other")
      (malebolge-mail-test--expect-invalid
       plan (malebolge-mail-test--plan-file dir plan)))
    (let ((plan (malebolge-mail-test--golden)))
      (setf (alist-get 'version plan) 2)
      (malebolge-mail-test--expect-invalid
       plan (malebolge-mail-test--plan-file dir plan)))
    (let ((plan (malebolge-mail-test--golden)))
      (setf (alist-get 'version plan) "1")
      (malebolge-mail-test--expect-invalid
       plan (malebolge-mail-test--plan-file dir plan)))))

(ert-deftest malebolge-mail-plan-of-refuses-unknown-action ()
  "Only the eight line actions are accepted."
  (malebolge-mail-test--with-plans-dir dir
    (let* ((plan (malebolge-mail-test--golden))
           (line (malebolge-mail-test--plan-line plan 1)))
      (setf (alist-get 'action line) "destroy")
      (malebolge-mail-test--expect-invalid
       plan (malebolge-mail-test--plan-file dir plan)))))

(ert-deftest malebolge-mail-plan-of-refuses-bad-line-numbering ()
  "Line numbers are exactly 1..n, each once, and none may be missing."
  (malebolge-mail-test--with-plans-dir dir
    ;; 1, 1, 3, ...
    (let* ((plan (malebolge-mail-test--golden))
           (line (malebolge-mail-test--plan-line plan 2)))
      (setf (alist-get 'line line) 1)
      (malebolge-mail-test--expect-invalid
       plan (malebolge-mail-test--plan-file dir plan)))
    ;; 2, 3, ..., n+1
    (let ((plan (malebolge-mail-test--golden)))
      (cl-loop for line in (alist-get 'lines plan)
               for index from 1
               do (setf (alist-get 'line line) (1+ index)))
      (malebolge-mail-test--expect-invalid
       plan (malebolge-mail-test--plan-file dir plan)))
    ;; the third line has no `line' field at all
    (let* ((plan (malebolge-mail-test--golden))
           (lines (alist-get 'lines plan)))
      (setcar (nthcdr 2 lines) (assq-delete-all 'line (nth 2 lines)))
      (malebolge-mail-test--expect-invalid
       plan (malebolge-mail-test--plan-file dir plan)))))

(ert-deftest malebolge-mail-plan-of-refuses-unusable-message-ids ()
  "Every `usable: false' Message-ID of text-rules.json is refused."
  (malebolge-mail-test--with-plans-dir dir
    (let ((cases (alist-get 'message_id (malebolge-mail-test--rules))))
      (cl-loop for case in cases
               for index from 0
               unless (eq (alist-get 'usable case) t)
               do (ert-info ((format "unusable message_id case %d" index))
                    (let* ((plan (malebolge-mail-test--golden))
                           (line (malebolge-mail-test--plan-line plan 1))
                           (message (car (alist-get 'messages line))))
                      (setf (alist-get 'message_id message)
                            (alist-get 'input case))
                      (malebolge-mail-test--expect-invalid
                       plan (malebolge-mail-test--plan-file dir plan))))))))

(ert-deftest malebolge-mail-plan-of-refuses-bad-paths ()
  "An IMAP path is 1..255 path characters, no quote, backslash or newline."
  (malebolge-mail-test--with-plans-dir dir
    (dolist (path (list "" (make-string 256 ?a) "a\"b" "a\\b" "a\nb"))
      (ert-info ((format "mailbox path %S" path))
        (let* ((plan (malebolge-mail-test--golden))
               (line (malebolge-mail-test--plan-line plan 1))
               (message (car (alist-get 'messages line))))
          (setf (alist-get 'mailboxes message) (list path))
          (malebolge-mail-test--expect-invalid
           plan (malebolge-mail-test--plan-file dir plan))))
      (ert-info ((format "target path %S" path))
        (let* ((plan (malebolge-mail-test--golden))
               (line (malebolge-mail-test--plan-line plan 2)))
          (setf (alist-get 'imap_path (alist-get 'target line)) path)
          (malebolge-mail-test--expect-invalid
           plan (malebolge-mail-test--plan-file dir plan)))))))

(ert-deftest malebolge-mail-plan-of-refuses-bad-ids-and-conversation ()
  "Ids are `[A-Za-z0-9_-]+' and the id must be the file's stem."
  (malebolge-mail-test--with-plans-dir dir
    (let ((plan (malebolge-mail-test--golden)))
      (setf (alist-get 'id plan) "a/b")
      (malebolge-mail-test--expect-invalid
       plan (expand-file-name "ab.json" dir)))
    (let ((plan (malebolge-mail-test--golden)))
      (malebolge-mail-test--expect-invalid
       plan (expand-file-name "not-the-id.json" dir)))
    (let ((plan (malebolge-mail-test--golden)))
      (setf (alist-get 'conversation plan) "a b")
      (malebolge-mail-test--expect-invalid
       plan (malebolge-mail-test--plan-file dir plan)))))

(ert-deftest malebolge-mail-plan-of-refuses-bad-created-at ()
  "`created_at' is an RFC 3339 timestamp with a zone."
  (malebolge-mail-test--with-plans-dir dir
    (dolist (stamp '("2026-10-30 14:05:12Z" "2026-10-30T14:05:12" "30 Oct 2026"))
      (ert-info ((format "created_at %S" stamp))
        (let ((plan (malebolge-mail-test--golden)))
          (setf (alist-get 'created_at plan) stamp)
          (malebolge-mail-test--expect-invalid
           plan (malebolge-mail-test--plan-file dir plan)))))))

(ert-deftest malebolge-mail-plan-of-refuses-move-without-target ()
  "A `move' line requires a non-null target."
  (malebolge-mail-test--with-plans-dir dir
    (let* ((plan (malebolge-mail-test--golden))
           (line (malebolge-mail-test--plan-line plan 2)))
      (setf (alist-get 'target line) :null)
      (malebolge-mail-test--expect-invalid
       plan (malebolge-mail-test--plan-file dir plan)))))

(ert-deftest malebolge-mail-plan-of-refuses-null-rationale-on-action-line ()
  "Only a `none' line may have a null rationale."
  (malebolge-mail-test--with-plans-dir dir
    (let* ((plan (malebolge-mail-test--golden))
           (line (malebolge-mail-test--plan-line plan 3)))
      (setf (alist-get 'rationale line) :null)
      (malebolge-mail-test--expect-invalid
       plan (malebolge-mail-test--plan-file dir plan)))))

(ert-deftest malebolge-mail-read-plan-wraps-parse-errors ()
  "Unreadable or unparsable files signal `malebolge-mail-invalid-plan'."
  (malebolge-mail-test--with-plans-dir dir
    (let* ((plan (malebolge-mail-test--golden))
           (file (malebolge-mail-test--plan-file dir plan)))
      (malebolge-mail-test--write-text file "{ not json")
      (let ((err (should-error (malebolge-mail--read-plan file)
                               :type 'malebolge-mail-invalid-plan)))
        (should (equal (cadr err) (expand-file-name file)))))
    (should-error (malebolge-mail--read-plan
                   (expand-file-name "AB-20261030T140512345Z.json" dir))
                  :type 'malebolge-mail-invalid-plan)))

(ert-deftest malebolge-mail-valid-plans-skips-invalid-newest-and-hidden-files ()
  "Only visible `*.json' files are read, and an invalid newest is skipped."
  (malebolge-mail-test--with-plans-dir dir
    (let* ((newest (malebolge-mail-test--plan-with
                    "BB-20261101T000000000Z" "CONVNEW" "2026-11-01T00:00:00Z"))
           (older (malebolge-mail-test--plan-with
                   "AA-20261030T140512345Z" "CONVOLD"
                   "2026-10-30T14:05:12.345Z"))
           (hidden (malebolge-mail-test--plan-with
                    "CC-20261102T000000000Z" "CONVHID" "2026-11-02T00:00:00Z"))
           (nested (malebolge-mail-test--plan-with
                     "DD-20261103T000000000Z" "CONVNEST"
                     "2026-11-03T00:00:00Z")))
      (malebolge-mail-test--write-plan dir older)
      (setf (alist-get 'format newest) "not-a-plan")
      (malebolge-mail-test--write-plan dir newest)
      (malebolge-mail-test--write-text (expand-file-name ".hidden.json" dir)
                                       (malebolge-mail-test--serialize hidden))
      (malebolge-mail-test--write-text (expand-file-name "x.txt" dir)
                                       (malebolge-mail-test--serialize hidden))
      (make-directory (expand-file-name "nested" dir) t)
      (malebolge-mail-test--write-text
       (expand-file-name "nested/DD-20261103T000000000Z.json" dir)
       (malebolge-mail-test--serialize nested))
      (let ((files (malebolge-mail--plan-files dir))
            (plans (malebolge-mail--valid-plans dir)))
        (should (equal (sort (mapcar #'file-name-nondirectory files) #'string<)
                       (list "AA-20261030T140512345Z.json"
                             "BB-20261101T000000000Z.json")))
        (should (= 1 (length plans)))
        (should (equal (alist-get 'id (cdr (car plans)))
                       "AA-20261030T140512345Z"))
        (should (equal (expand-file-name (car (car plans)))
                       (expand-file-name
                        (malebolge-mail-test--plan-file dir older))))))))

;;; VT-3: the renderer, the plan buffer and following links

(ert-deftest malebolge-mail-render-risk-order ()
  "Headings come riskiest first, ties in line order, each carrying its line."
  (let* ((plan (malebolge-mail-test--golden))
         (text (malebolge-mail--render plan nil "fastmail"))
         (runs (malebolge-mail-test--heading-runs text)))
    (should (equal (mapcar (lambda (run) (nth 3 run)) runs)
                   '(7 2 1 4 3 6 5 8)))
    (dolist (run runs)
      (should (string-prefix-p "* " (nth 2 run)))
      (should-not (string-match-p "\n" (nth 2 run))))
    (dolist (spec '((7 . "DELETE") (2 . "MOVE") (1 . "ARCHIVE")
                    (3 . "MARK") (4 . "MARK") (6 . "UNFLAG")
                    (5 . "FLAG") (8 . "WITHHELD")))
      (should (string-match-p (cdr spec)
                              (malebolge-mail-test--heading text (car spec)))))))

(ert-deftest malebolge-mail-render-heading-counts-and-status ()
  "Every heading carries its message count; status is a tag, none has none."
  (let* ((plan (malebolge-mail-test--golden))
         (text (malebolge-mail--render plan nil "fastmail")))
    (dolist (line (alist-get 'lines plan))
      (let* ((number (alist-get 'line line))
             (count (length (alist-get 'messages line)))
             (heading (malebolge-mail-test--heading text number)))
        (should heading)
        (should (string-match-p (format "\\b%d msgs?\\b" count) heading))
        (if (equal (alist-get 'action line) "none")
            (progn
              (should-not (string-match-p ":not_applied:" heading))
              (should-not (string-match-p ":[a-z_]+:" heading)))
          (should (string-match-p ":not_applied:" heading)))))
    ;; the withheld line says so
    (should (string-match-p "⚠" (malebolge-mail-test--heading text 7)))
    (should (string-match-p "no action"
                            (malebolge-mail-test--heading text 8)))))

(ert-deftest malebolge-mail-render-rationale-quoted-and-escaped ()
  "The rationale sits in ⟪…⟫ after both text rules, on one line."
  (let* ((plan (malebolge-mail-test--golden))
         (line (malebolge-mail-test--plan-line plan 2)))
    (setf (alist-get 'rationale line) "[[x]] | \u202e\nFAKE")
    (let* ((text (malebolge-mail--render plan nil "fastmail"))
           (section (malebolge-mail-test--section text 2))
           (rationale (cl-find-if (lambda (candidate)
                                    (string-match-p "^  ⟪" candidate))
                                  (split-string section "\n"))))
      (should rationale)
      (should (string-match-p "⟪.*⟫\\s-*$" rationale))
      (should-not (string-match-p "\\[\\[" rationale))
      (should-not (string-match-p "]]" rationale))
      (should-not (string-match-p "|" rationale))
      (should-not (string-match-p "\u202e" rationale))
      (should-not (string-match-p "\n" rationale))
      (should (string-match-p "¦" rationale))
      (should (string-match-p "\\[ \\[" rationale)))
    ;; the none line has no rationale line
    (let* ((text (malebolge-mail--render plan nil "fastmail"))
           (section (malebolge-mail-test--section text 8)))
      (should-not (cl-find-if (lambda (candidate)
                                (string-match-p "^  ⟪" candidate))
                              (split-string section "\n"))))))

(ert-deftest malebolge-mail-render-plan-note-for-withheld ()
  "A non-zero withheld count adds exactly one note line under the title."
  (let* ((plan (malebolge-mail-test--plan-with
                "AA-20261101T000000000Z" "AA" "2026-11-01T00:00:00Z")))
    (setf (alist-get 'withheld_missing plan) 0)
    (setf (alist-get 'withheld_overflow plan) 0)
    (let* ((text (malebolge-mail--render plan nil "fastmail"))
           (header (malebolge-mail-test--header-region text)))
      (should (= 2 (malebolge-mail-test--line-count header))))
    (setf (alist-get 'withheld_missing plan) 3)
    (let* ((text (malebolge-mail--render plan nil "fastmail"))
           (header (malebolge-mail-test--header-region text)))
      (should (= 3 (malebolge-mail-test--line-count header)))
      (should (string-match-p "3" header)))
    (setf (alist-get 'withheld_missing plan) 0)
    (setf (alist-get 'withheld_overflow plan) 4)
    (let* ((text (malebolge-mail--render plan nil "fastmail"))
           (header (malebolge-mail-test--header-region text)))
      (should (= 3 (malebolge-mail-test--line-count header)))
      (should (string-match-p "4" header)))))

(ert-deftest malebolge-mail-render-links-carry-property ()
  "Every link is `malebolge-mail:L.N' and only links carry the property."
  (let* ((plan (malebolge-mail-test--golden))
         (text (malebolge-mail--render plan nil "fastmail"))
         (links (malebolge-mail-test--runs text 'malebolge-mail-link))
         (messages (cl-loop for line in (alist-get 'lines plan)
                            sum (length (alist-get 'messages line)))))
    (should (equal (length links) messages))
    (dolist (link links)
      (let ((body (nth 2 link))
            (property (nth 3 link)))
        (should (string-match
                 "\\`\\[\\[malebolge-mail:\\([0-9]+\\)\\.\\([0-9]+\\)\\]\\[.*\\]\\]\\'"
                 body))
        (let* ((number (string-to-number (match-string 1 body)))
               (index (string-to-number (match-string 2 body)))
               (line (malebolge-mail-test--plan-line plan number))
               (message (nth (1- index) (alist-get 'messages line))))
          (should line)
          (should message)
          (should (equal (car property)
                         (concat "nnimap+fastmail:"
                                 (car (alist-get 'mailboxes message)))))
          (should (equal (cdr property)
                         (alist-get 'message_id message))))))
    ;; no `[[' outside the renderer's own links
    (let ((pos 0))
      (while (string-match "\\[\\[" text pos)
        (should (get-text-property (match-beginning 0)
                                   'malebolge-mail-link text))
        (setq pos (1+ (match-beginning 0)))))))

(ert-deftest malebolge-mail-render-rows-come-from-snapshot ()
  "Rows use the snapshot's sender and subject, never the rationale's text."
  (let* ((plan (malebolge-mail-test--golden))
         (line (malebolge-mail-test--plan-line plan 1)))
    (setf (alist-get 'rationale line)
          "FAKE SENDER <fake@example.com> Subject: Totally Different")
    (let* ((text (malebolge-mail--render plan nil "fastmail"))
           (section (malebolge-mail-test--section text 1))
           (lines (split-string section "\n"))
           (rows (cl-remove-if-not (lambda (candidate)
                                     (string-prefix-p "  |" candidate))
                                   lines))
           (rationale (cl-find-if (lambda (candidate)
                                    (string-match-p "^  ⟪" candidate))
                                  lines)))
      (should (= 2 (length rows)))
      (should (cl-some (lambda (row)
                         (string-match-p
                          (regexp-quote "Alice Example <alice@example.com>")
                          row))
                       rows))
      (should (cl-some (lambda (row)
                         (string-match-p
                          (regexp-quote "Re: [ [x] ] ¦ *y") row))
                       rows))
      (should-not (cl-some (lambda (row)
                             (string-match-p "fake@example.com" row))
                           rows))
      (should rationale)
      (should (string-match-p "fake@example.com" rationale)))
    ;; a null sender name leaves just the address
    (let* ((text (malebolge-mail--render plan nil "fastmail"))
           (section (malebolge-mail-test--section text 3))
           (rows (cl-remove-if-not (lambda (candidate)
                                     (string-prefix-p "  |" candidate))
                                   (split-string section "\n"))))
      (should (cl-some (lambda (row)
                         (string-match-p "news@example.org" row))
                       rows)))))

(ert-deftest malebolge-mail-render-groups-past-ten-with-withheld-separate ()
  "Over ten messages: one sender row with ×n and no link; withheld apart."
  (let* ((plan (malebolge-mail-test--golden))
         (line (malebolge-mail-test--plan-line plan 3))
         (many (cl-loop for index from 1 to 12
                        collect (malebolge-mail-test--message
                                 (format "G%d" index)
                                 (format "g%d@example.com" index)
                                 "Alice Example" "alice@example.com"
                                 (format "Subject %d" index)))))
    (setf (alist-get 'messages line)
          (append many
                  (list (malebolge-mail-test--message
                         "GW" "gw@example.com" "Alice Example"
                         "alice@example.com" "Hostile one"
                         '((reason . "hostile") (detail . "spoofing"))))))
    (let* ((text (malebolge-mail--render plan nil "fastmail"))
           (section (malebolge-mail-test--section text 3))
           (lines (split-string section "\n"))
           (rows (cl-remove-if-not (lambda (candidate)
                                     (string-prefix-p "  |" candidate))
                                   lines))
           (group (cl-find-if (lambda (row)
                                (string-match-p "×12" row))
                              rows))
           (links (malebolge-mail-test--runs section 'malebolge-mail-link)))
      (should (= 2 (length rows)))
      (should group)
      (should-not (string-match-p "\\[\\[" group))
      (should-not (string-match-p "malebolge-mail:" group))
      (should (= 1 (length links)))
      (should (string-match-p "malebolge-mail:3\\.13" (nth 2 (car links))))
      (should (equal (cdr (nth 3 (car links))) "gw@example.com"))
      (should (cl-some (lambda (row) (string-match-p "⚠" row)) rows)))))

(ert-deftest malebolge-mail-render-flag-and-unflag-notes ()
  "The flag and unflag headings carry a note; ordinary headings do not."
  (let* ((plan (malebolge-mail-test--golden))
         (text (malebolge-mail--render plan nil "fastmail")))
    (dolist (number '(5 6))
      (should (string-match-p "[(].*[)]"
                              (malebolge-mail-test--heading text number))))
    (dolist (number '(1 2 3 4 7))
      (should-not (string-match-p "[(]"
                                  (malebolge-mail-test--heading
                                   text number))))))

(ert-deftest malebolge-mail-show-buffer-is-read-only-and-fileless ()
  "The plan buffer is in the mode, read-only, and visits no file."
  (malebolge-mail-test--with-plans-dir dir
    (let* ((plan (malebolge-mail-test--golden))
           (file (malebolge-mail-test--write-plan dir plan))
           (buffer (malebolge-mail--show file plan)))
      (unwind-protect
          (with-current-buffer buffer
            (should (equal (buffer-name)
                           (format "*malebolge-mail-plan %s*"
                                   (alist-get 'id plan))))
            (should (eq major-mode 'malebolge-mail-plan-mode))
            (should (derived-mode-p 'org-mode))
            (should-not buffer-file-name)
            (should buffer-read-only)
            (should (equal malebolge-mail--plan plan))
            (should (equal (expand-file-name malebolge-mail--plan-file)
                           (expand-file-name file)))
            (should (equal (point) (point-min))))
        (when (buffer-live-p buffer) (kill-buffer buffer))))))

(ert-deftest malebolge-mail-follow-follows-renderer-link ()
  "Following a link calls `org-gnus-follow-link' with the property's values."
  (malebolge-mail-test--with-plans-dir dir
    (let* ((plan (malebolge-mail-test--golden))
           (file (malebolge-mail-test--write-plan dir plan))
           (buffer (malebolge-mail--show file plan))
           (calls nil))
      (unwind-protect
          (with-current-buffer buffer
            (let ((position (malebolge-mail-test--first-link-position)))
              (should position)
              (goto-char position)
              (let ((property (get-text-property position 'malebolge-mail-link)))
                (should property)
                (cl-letf (((symbol-function 'org-gnus-follow-link)
                           (lambda (&rest args) (push args calls))))
                  (malebolge-mail-follow))
                (should (equal calls
                               (list (list (car property) (cdr property))))))))
        (when (buffer-live-p buffer) (kill-buffer buffer))))))

(ert-deftest malebolge-mail-follow-refuses-plain-text ()
  "Text that is not a renderer link is a `user-error', and nothing follows."
  (malebolge-mail-test--with-plans-dir dir
    (let* ((plan (malebolge-mail-test--golden))
           (line (malebolge-mail-test--plan-line plan 1)))
      (setf (alist-get 'rationale line)
            "elisp:(x) [[malebolge-mail:1.1]]")
      (let ((file (malebolge-mail-test--write-plan dir plan))
            (calls nil))
        (let ((buffer (malebolge-mail--show file plan)))
          (unwind-protect
              (with-current-buffer buffer
                (goto-char (point-min))
                (should (search-forward "elisp:(x)" nil t))
                (goto-char (match-beginning 0))
                (should-not (get-text-property (point) 'malebolge-mail-link))
                (cl-letf (((symbol-function 'org-gnus-follow-link)
                           (lambda (&rest args) (push args calls))))
                  (should-error (malebolge-mail-follow) :type 'user-error))
                (should-not calls))
            (when (buffer-live-p buffer) (kill-buffer buffer))))))))

(ert-deftest malebolge-mail-mode-keys-follow ()
  "`C-c C-o' follows, and org's own opening is intercepted by the hook."
  (malebolge-mail-test--with-plans-dir dir
    (let* ((plan (malebolge-mail-test--golden))
           (file (malebolge-mail-test--write-plan dir plan))
           (buffer (malebolge-mail--show file plan)))
      (unwind-protect
          (with-current-buffer buffer
            (should (eq (key-binding (kbd "C-c C-o")) 'malebolge-mail-follow))
            ;; `org-open-at-point' runs this buffer-local hook first, so
            ;; org's own opening never runs on plan text.
            (should (memq #'malebolge-mail--open-at-point
                          org-open-at-point-functions))
            (should (local-variable-p 'org-open-at-point-functions)))
        (when (buffer-live-p buffer) (kill-buffer buffer))))))

;;; VT-4: line status and dismissing

(ert-deftest malebolge-mail-line-status-not-applied ()
  "No records, or only a companion record, mean not applied."
  (let* ((plan (malebolge-mail-test--golden))
         (archive (malebolge-mail-test--plan-line plan 1))
         (flag (malebolge-mail-test--plan-line plan 5)))
    (should (eq (malebolge-mail-test--status archive nil) 'not_applied))
    (should (eq (malebolge-mail-test--status
                 flag (list (malebolge-mail-test--rec
                             5 "m6@example.com" "mark_read" :null "ok")))
                'not_applied))))

(ert-deftest malebolge-mail-line-status-applied ()
  "Every message ok and matching the line means applied."
  (let* ((plan (malebolge-mail-test--golden))
         (archive (malebolge-mail-test--plan-line plan 1))
         (move (malebolge-mail-test--plan-line plan 2)))
    (should (eq (malebolge-mail-test--status
                 archive
                 (list (malebolge-mail-test--rec
                        1 "m1@example.com" "move" "Archive" "ok")
                       (malebolge-mail-test--rec
                        1 "m2@example.com" "move" "Archive" "ok")))
                'applied))
    (should (eq (malebolge-mail-test--status
                 move
                 (list (malebolge-mail-test--rec
                        2 "m3@example.com" "move" "deduction/fy15" "ok")))
                'applied))))

(ert-deftest malebolge-mail-line-status-failed ()
  "A latest record with failed or not_found means failed."
  (let* ((plan (malebolge-mail-test--golden))
         (archive (malebolge-mail-test--plan-line plan 1)))
    (should (eq (malebolge-mail-test--status
                 archive
                 (list (malebolge-mail-test--rec
                        1 "m1@example.com" "move" "Archive" "not_found")
                       (malebolge-mail-test--rec
                        1 "m2@example.com" "move" "Archive" "ok")))
                'failed))
    (should (eq (malebolge-mail-test--status
                 archive
                 (list (malebolge-mail-test--rec
                        1 "m1@example.com" "move" "Archive" "failed")
                       (malebolge-mail-test--rec
                        1 "m2@example.com" "move" "Archive" "ok")))
                'failed))
    (should (eq (malebolge-mail-test--status
                 archive
                 (list (malebolge-mail-test--rec
                        1 "m1@example.com" "move" "Archive" "ok")
                       (malebolge-mail-test--rec
                        1 "m1@example.com" "move" "Archive" "not_found")
                       (malebolge-mail-test--rec
                        1 "m2@example.com" "move" "Archive" "ok")))
                'failed))))

(ert-deftest malebolge-mail-line-status-varied ()
  "Partial coverage, another act or another target mean varied."
  (let* ((plan (malebolge-mail-test--golden))
         (archive (malebolge-mail-test--plan-line plan 1))
         (move (malebolge-mail-test--plan-line plan 2)))
    ;; only one of the two messages has a record
    (should (eq (malebolge-mail-test--status
                 archive
                 (list (malebolge-mail-test--rec
                        1 "m1@example.com" "move" "Archive" "ok")))
                'varied))
    ;; both recorded, but with another act
    (should (eq (malebolge-mail-test--status
                 archive
                 (list (malebolge-mail-test--rec
                        1 "m1@example.com" "flag" :null "ok")
                       (malebolge-mail-test--rec
                        1 "m2@example.com" "flag" :null "ok")))
                'varied))
    ;; both recorded as moves, but to another target
    (should (eq (malebolge-mail-test--status
                 archive
                 (list (malebolge-mail-test--rec
                        1 "m1@example.com" "move" "Other" "ok")
                       (malebolge-mail-test--rec
                        1 "m2@example.com" "move" "Other" "ok")))
                'varied))
    ;; a move line only matches the act `move'
    (should (eq (malebolge-mail-test--status
                 move
                 (list (malebolge-mail-test--rec
                        2 "m3@example.com" "archive" "deduction/fy15" "ok")))
                'varied))))

(ert-deftest malebolge-mail-line-status-latest-record-wins ()
  "The last record for a message decides its outcome."
  (let* ((plan (malebolge-mail-test--golden))
         (archive (malebolge-mail-test--plan-line plan 1))
         (flag (malebolge-mail-test--plan-line plan 5)))
    (should (eq (malebolge-mail-test--status
                 archive
                 (list (malebolge-mail-test--rec
                        1 "m1@example.com" "move" "Archive" "failed")
                       (malebolge-mail-test--rec
                        1 "m1@example.com" "move" "Archive" "ok")
                       (malebolge-mail-test--rec
                        1 "m2@example.com" "move" "Archive" "ok")))
                'applied))
    (should (eq (malebolge-mail-test--status
                 flag
                 (list (malebolge-mail-test--rec
                        5 "m6@example.com" "flag" :null "failed")
                       (malebolge-mail-test--rec
                        5 "m6@example.com" "flag" :null "ok")))
                'applied))))

(ert-deftest malebolge-mail-line-status-companion-records-ignored ()
  "mark_read on a flag line and mark_unread on an unflag line are companions."
  (let* ((plan (malebolge-mail-test--golden))
         (flag (malebolge-mail-test--plan-line plan 5))
         (unflag (malebolge-mail-test--plan-line plan 6)))
    (should (eq (malebolge-mail-test--status
                 flag
                 (list (malebolge-mail-test--rec
                        5 "m6@example.com" "flag" :null "ok")
                       (malebolge-mail-test--rec
                        5 "m6@example.com" "mark_read" :null "ok")))
                'applied))
    (should (eq (malebolge-mail-test--status
                 unflag
                 (list (malebolge-mail-test--rec
                        6 "m7@example.com" "unflag" :null "ok")
                       (malebolge-mail-test--rec
                        6 "m7@example.com" "mark_unread" :null "ok")))
                'applied))))

(ert-deftest malebolge-mail-line-status-ignores-other-lines ()
  "Records of another line do not count."
  (let* ((plan (malebolge-mail-test--golden))
         (archive (malebolge-mail-test--plan-line plan 1)))
    (should (eq (malebolge-mail-test--status
                 archive
                 (list (malebolge-mail-test--rec
                        2 "m3@example.com" "move" "deduction/fy15" "ok")
                       (malebolge-mail-test--rec
                        7 "e81f.alert@anz-secure.co" "move" "Trash" "ok")
                       ;; Line 1's own messages, logged against another line.
                       (malebolge-mail-test--rec
                        2 "m1@example.com" "move" "Archive" "ok")
                       (malebolge-mail-test--rec
                        2 "m2@example.com" "move" "Archive" "ok")))
                'not_applied))))

(ert-deftest malebolge-mail-line-status-none-line-is-nil ()
  "A `none' line has no status, whatever the log says."
  (let* ((plan (malebolge-mail-test--golden))
         (none (malebolge-mail-test--plan-line plan 8)))
    (should-not (malebolge-mail-test--status none nil))
    (should-not (malebolge-mail-test--status
                 none
                 (list (malebolge-mail-test--rec
                        8 "m9@example.net" "flag" :null "ok"))))))

(ert-deftest malebolge-mail-dismiss-declined-keeps-file ()
  "Answering no leaves the plan file, the act log and the buffer alone."
  (malebolge-mail-test--with-plans-dir dir
    (let* ((plan (malebolge-mail-test--golden))
           (file (malebolge-mail-test--write-plan dir plan))
           (before (directory-files dir))
           (buffer (malebolge-mail--show file plan)))
      (unwind-protect
          (progn
            (cl-letf (((symbol-function 'y-or-n-p)
                       (lambda (&rest _) nil)))
              (with-current-buffer buffer (malebolge-mail-dismiss)))
            (should (file-exists-p file))
            (should (equal (directory-files dir) before))
            ;; Nothing lands in the acts directory either.
            (should-not (file-exists-p (malebolge-mail-test--acts-file)))
            (should-not (malebolge-mail-test--file-lines
                         (malebolge-mail-test--acts-file)))
            (should (buffer-live-p buffer)))
        (when (buffer-live-p buffer) (kill-buffer buffer))))))

(ert-deftest malebolge-mail-dismiss-appends-dismissed-record-and-keeps-file ()
  "Answering yes logs one dismissed record and leaves the plans directory."
  (malebolge-mail-test--with-plans-dir dir
    (let* ((plan (malebolge-mail-test--golden))
           (file (malebolge-mail-test--write-plan dir plan))
           (before (directory-files dir))
           (buffer (malebolge-mail--show file plan)))
      (cl-letf (((symbol-function 'y-or-n-p)
                 (lambda (&rest _) t)))
        (with-current-buffer buffer (malebolge-mail-dismiss)))
      ;; One dismissed record, the shape `--act-record' pins.
      (let ((lines (malebolge-mail-test--file-lines
                    (malebolge-mail-test--acts-file))))
        (should (= 1 (length lines)))
        (let ((record (malebolge-mail-test--parse-json-line (car lines))))
          (should (equal (sort (mapcar (lambda (entry)
                                         (symbol-name (car entry)))
                                       record)
                               #'string<)
                         '("act" "from" "line" "message_id" "plan" "result"
                           "time" "to" "version" "via")))
          (should (equal (alist-get 'plan record) (alist-get 'id plan)))
          (should (eq (alist-get 'line record) :null))
          (should (eq (alist-get 'message_id record) :null))
          (should (equal (alist-get 'act record) "dismissed"))
          (should (eq (alist-get 'from record) :null))
          (should (eq (alist-get 'to record) :null))
          (should (equal (alist-get 'result record) "ok"))
          (should (equal (alist-get 'via record) "malebolge"))
          (should (stringp (alist-get 'time record)))))
      ;; Nothing in the plans directory was moved, renamed or created.
      (should (file-exists-p file))
      (should (equal (directory-files dir) before))
      (should-not (cl-some (lambda (name) (string-match-p "dismiss" name))
                           before))
      (should-not (buffer-live-p buffer))
      ;; The only plan is dismissed, so no newest plan is left to show.
      (should-error (malebolge-mail-plan) :type 'user-error))))

;;; VT-5: commands, settings and the act record

(ert-deftest malebolge-mail-plan-requires-plans-directory ()
  "An unset plans directory is a `user-error' naming the variable."
  (let ((malebolge-mail-plans-directory nil))
    (let ((err (should-error (malebolge-mail-plan) :type 'user-error)))
      (should (string-match-p "malebolge-mail-plans-directory"
                              (error-message-string err))))
    (let ((err (should-error (malebolge-mail--plans-directory)
                             :type 'user-error)))
      (should (string-match-p "malebolge-mail-plans-directory"
                              (error-message-string err))))))

(ert-deftest malebolge-mail-plan-opens-newest-valid ()
  "Without a prefix argument the newest valid plan is shown."
  (malebolge-mail-test--with-plans-dir dir
    (let* ((newest (malebolge-mail-test--plan-with
                    "BB-20261101T000000000Z" "CONVNEW"
                    "2026-11-01T00:00:00Z"))
           (older (malebolge-mail-test--plan-with
                   "AA-20261030T140512345Z" "CONVOLD"
                   "2026-10-30T14:05:12.345Z")))
      (malebolge-mail-test--write-plan dir older)
      (malebolge-mail-test--write-plan dir newest)
      (unwind-protect
          (progn
            (malebolge-mail-plan)
            (let ((buffer (get-buffer
                           (format "*malebolge-mail-plan %s*"
                                   (alist-get 'id newest)))))
              (should buffer)
              (with-current-buffer buffer
                (should (eq major-mode 'malebolge-mail-plan-mode))
                (should (equal (alist-get 'id malebolge-mail--plan)
                               (alist-get 'id newest)))))
            (should-not (get-buffer
                         (format "*malebolge-mail-plan %s*"
                                 (alist-get 'id older)))))
        (dolist (id (list (alist-get 'id newest) (alist-get 'id older)))
          (let ((buffer (get-buffer (format "*malebolge-mail-plan %s*" id))))
            (when (buffer-live-p buffer) (kill-buffer buffer))))))))

(ert-deftest malebolge-mail-plan-prefix-reads-labels-newest-first ()
  "C-u reads labels newest first and opens the chosen plan."
  (malebolge-mail-test--with-plans-dir dir
    (let* ((newest (malebolge-mail-test--plan-with
                    "BB-20261101T000000000Z" "CONVNEW"
                    "2026-11-01T00:00:00.900Z"))
           (older (malebolge-mail-test--plan-with
                   "AA-20261030T140512345Z" "CONVOLD"
                   "2026-10-30T14:05:12.345Z")))
      (setf (alist-get 'lines older)
            (list (malebolge-mail-test--plan-line older 1)))
      (malebolge-mail-test--write-plan dir older)
      (malebolge-mail-test--write-plan dir newest)
      (let (labels)
        (unwind-protect
            (progn
              (cl-letf (((symbol-function 'completing-read)
                         (lambda (_prompt collection &rest _)
                           (setq labels (malebolge-mail-test--completions
                                         collection))
                           (nth 1 labels))))
                (malebolge-mail-plan '(4)))
              (should (= 2 (length labels)))
              (should (string-match-p "CONVNEW" (nth 0 labels)))
              (should (string-match-p "CONVOLD" (nth 1 labels)))
              (should (string-match-p "8 lines · 9 msgs" (nth 0 labels)))
              (should (string-match-p "1 lines · 2 msgs" (nth 1 labels)))
              (should (cl-every (lambda (label)
                                  (string-match-p " · conversation " label))
                                labels))
              ;; labels keep the raw created_at (millisecond precision)
              (should (string-match-p "2026-11-01T00:00:00\\.900Z"
                                      (nth 0 labels)))
              (should (string-match-p "2026-10-30T14:05:12\\.345Z"
                                      (nth 1 labels)))
              (let ((buffer (get-buffer
                             (format "*malebolge-mail-plan %s*"
                                     (alist-get 'id older)))))
                (should buffer)
                (with-current-buffer buffer
                  (should (equal (alist-get 'id malebolge-mail--plan)
                                 (alist-get 'id older))))))
          (dolist (id (list (alist-get 'id newest) (alist-get 'id older)))
            (let ((buffer (get-buffer (format "*malebolge-mail-plan %s*" id))))
              (when (buffer-live-p buffer) (kill-buffer buffer)))))))))

(ert-deftest malebolge-mail-server-defaults-to-fastmail ()
  "The server setting defaults to Fastmail."
  (should (equal (default-value 'malebolge-mail-server) "fastmail")))

;;; DEC-119: the act log lives outside the jail-bound plans directory

(defun malebolge-mail-test--user-error-naming (variable thunk)
  "Assert THUNK signals `user-error' whose message names VARIABLE."
  (let ((err (should-error (funcall thunk) :type 'user-error)))
    (should (string-match-p (regexp-quote variable)
                            (error-message-string err)))
    err))

(ert-deftest malebolge-mail-plan-skips-dismissed-plans ()
  "A plan with a dismissed act record is offered nowhere."
  (malebolge-mail-test--with-plans-dir dir
    (let* ((newest (malebolge-mail-test--plan-with
                    "BB-20261101T000000000Z" "CONVNEW"
                    "2026-11-01T00:00:00Z"))
           (older (malebolge-mail-test--plan-with
                   "AA-20261030T140512345Z" "CONVOLD"
                   "2026-10-30T14:05:12.345Z")))
      (malebolge-mail-test--write-plan dir older)
      (malebolge-mail-test--write-plan dir newest)
      (malebolge-mail--append-act
       (malebolge-mail--act-record (alist-get 'id newest) nil nil "dismissed"
                                   nil nil "ok" "malebolge"
                                   "2026-11-01T00:00:01Z"))
      ;; Other acts on a plan do not dismiss it.
      (malebolge-mail--append-act
       (malebolge-mail--act-record (alist-get 'id older) 1 "m1@example.com"
                                   "move" "INBOX" "Archive" "ok" "gnus"
                                   "2026-11-01T00:00:02Z"))
      (should (equal (malebolge-mail--dismissed-plan-ids)
                     (list (alist-get 'id newest))))
      (unwind-protect
          (progn
            ;; No prefix: the newest plan is dismissed, so the older one shows.
            (malebolge-mail-plan)
            (let ((buffer (get-buffer
                           (format "*malebolge-mail-plan %s*"
                                   (alist-get 'id older)))))
              (should buffer)
              (with-current-buffer buffer
                (should (equal (alist-get 'id malebolge-mail--plan)
                               (alist-get 'id older)))))
            (should-not (get-buffer
                         (format "*malebolge-mail-plan %s*"
                                 (alist-get 'id newest))))
            ;; C-u: only the older plan is in the collection.
            (let (labels)
              (cl-letf (((symbol-function 'completing-read)
                         (lambda (_prompt collection &rest _)
                           (setq labels (malebolge-mail-test--completions
                                         collection))
                           (car labels))))
                (malebolge-mail-plan '(4)))
              (should (= 1 (length labels)))
              (should (string-match-p "CONVOLD" (car labels)))
              (should-not (string-match-p "CONVNEW" (car labels)))))
        (dolist (id (list (alist-get 'id newest) (alist-get 'id older)))
          (let ((buffer (get-buffer (format "*malebolge-mail-plan %s*" id))))
            (when (buffer-live-p buffer) (kill-buffer buffer))))))))

(ert-deftest malebolge-mail-acts-directory-receives-act-records ()
  "Act records land in the acts directory; the plans directory is untouched."
  (malebolge-mail-test--with-plans-dir dir
    (let* ((plan (malebolge-mail-test--golden))
           (file (malebolge-mail-test--write-plan dir plan))
           (before (directory-files dir))
           (record (malebolge-mail-test--rec
                    1 "m1@example.com" "move" "Archive" "ok")))
      (should (file-exists-p file))
      (should (equal (file-name-nondirectory (malebolge-mail--acts-file))
                     "acts.jsonl"))
      (should (equal (expand-file-name (malebolge-mail--acts-file))
                     (malebolge-mail-test--acts-file)))
      (should (file-in-directory-p (malebolge-mail--acts-file)
                                   malebolge-mail-acts-directory))
      (should (malebolge-mail--append-act record))
      (let ((lines (malebolge-mail-test--file-lines
                    (malebolge-mail-test--acts-file))))
        (should (= 1 (length lines)))
        (should (equal (malebolge-mail-test--parse-json-line (car lines))
                       record)))
      (should (equal (directory-files dir) before))
      ;; A not-yet-existing acts directory is created, parents and all.
      (let ((malebolge-mail-acts-directory
             (expand-file-name "deeper/nested" malebolge-mail-acts-directory)))
        (should-not (file-exists-p malebolge-mail-acts-directory))
        (should (malebolge-mail--append-act record))
        (should (file-directory-p malebolge-mail-acts-directory))
        (should (= 1 (length (malebolge-mail-test--file-lines
                              (malebolge-mail-test--acts-file))))))
      (should (equal (directory-files dir) before)))))

(ert-deftest malebolge-mail-acts-directory-unset-refuses ()
  "An unset acts directory refuses before Gnus, the log or a question."
  (malebolge-mail-test--with-plans-dir dir
    (let* ((plan (malebolge-mail-test--golden))
           (file (malebolge-mail-test--write-plan dir plan))
           (before (directory-files dir)))
      ;; Showing the buffer reads acts, so do it before unbinding.
      (let ((buffer (malebolge-mail--show file plan)))
        (unwind-protect
            (let ((malebolge-mail-acts-directory nil))
              (malebolge-mail-test--user-error-naming
               "malebolge-mail-acts-directory"
               #'malebolge-mail--acts-directory)
              (malebolge-mail-test--user-error-naming
               "malebolge-mail-acts-directory"
               (lambda () (malebolge-mail--read-acts (alist-get 'id plan))))
              ;; A valid plan is present and it still refuses.
              (malebolge-mail-test--user-error-naming
               "malebolge-mail-acts-directory"
               #'malebolge-mail-plan)
              ;; Dismiss refuses before asking.
              (let ((asked nil))
                (cl-letf (((symbol-function 'y-or-n-p)
                           (lambda (&rest _) (setq asked t) t)))
                  (with-current-buffer buffer
                    (malebolge-mail-test--user-error-naming
                     "malebolge-mail-acts-directory"
                     #'malebolge-mail-dismiss)))
                (should-not asked))
              (should (file-exists-p file))
              (should (equal (directory-files dir) before))
              ;; The append warns and writes nothing in the plans directory.
              (let ((warnings nil))
                (cl-letf (((symbol-function 'display-warning)
                           (lambda (&rest args) (push args warnings))))
                  (should-not
                   (malebolge-mail--append-act
                    (malebolge-mail--act-record
                     (alist-get 'id plan) nil nil "dismissed"
                     nil nil "ok" "malebolge" "2026-11-01T00:00:01Z"))))
                (should warnings)
                (should (eq (car (car warnings)) 'malebolge-mail)))
              (should (equal (directory-files dir) before)))
          (when (buffer-live-p buffer) (kill-buffer buffer)))))))

(ert-deftest malebolge-mail-open-line-refuses-unset-acts-directory ()
  "Opening a line refuses before Gnus when the acts directory is unset."
  (malebolge-mail-test--with-plans-dir dir
    (let* ((plan (malebolge-mail-test--golden))
           (file (malebolge-mail-test--write-plan dir plan))
           ;; Showing the buffer reads acts, so do it before unbinding.
           (buffer (malebolge-mail--show file plan)))
      (unwind-protect
          (let ((malebolge-mail-acts-directory nil)
                (gnus nil))
            (cl-letf (((symbol-function 'malebolge-mail--require-gnus)
                       (lambda () (setq gnus t))))
              (with-current-buffer buffer
                (malebolge-mail-test--user-error-naming
                 "malebolge-mail-acts-directory"
                 #'malebolge-mail-open-line)))
            (should-not gnus))
        (when (buffer-live-p buffer) (kill-buffer buffer))))))

(ert-deftest malebolge-mail-acts-directory-inside-plans-refuses ()
  "An acts directory that is or is inside the plans directory is refused."
  (malebolge-mail-test--with-plans-dir dir
    (let ((record (malebolge-mail-test--rec
                   1 "m1@example.com" "move" "Archive" "ok")))
      (cl-flet ((refuse (setting)
                  (let ((before (directory-files dir)))
                    (let ((malebolge-mail-acts-directory setting))
                      (malebolge-mail-test--user-error-naming
                       "malebolge-mail-acts-directory"
                       #'malebolge-mail--acts-directory)
                      (let ((warnings nil))
                        (cl-letf (((symbol-function 'display-warning)
                                   (lambda (&rest args) (push args warnings))))
                          (should-not (malebolge-mail--append-act record)))
                        (should warnings)
                        (should (eq (car (car warnings)) 'malebolge-mail))))
                    (should (equal (directory-files dir) before)))))
        ;; The plans directory itself.
        (refuse dir)
        ;; A directory inside the plans directory, created by nobody.
        (let ((inside (expand-file-name "acts-here" dir)))
          (refuse inside)
          (should-not (file-exists-p inside)))))))

(ert-deftest malebolge-mail-act-record-shape-and-json ()
  "The record has exactly the ten pinned keys, in order, nil becoming null."
  (let ((record (malebolge-mail--act-record
                 "01JCZ-20261030T140512345Z" 2 "m@x" "move"
                 "INBOX" "Archive" "ok" "malebolge"
                 "2026-10-30T14:20:03.120Z")))
    (should (equal (mapcar #'car record)
                   '(version time plan line message_id act from to result via)))
    (should (equal (alist-get 'version record) 1))
    (should (equal (json-serialize record)
                   (concat
                    "{\"version\":1,"
                    "\"time\":\"2026-10-30T14:20:03.120Z\","
                    "\"plan\":\"01JCZ-20261030T140512345Z\","
                    "\"line\":2,"
                    "\"message_id\":\"m@x\","
                    "\"act\":\"move\","
                    "\"from\":\"INBOX\","
                    "\"to\":\"Archive\","
                    "\"result\":\"ok\","
                    "\"via\":\"malebolge\"}"))))
  (let ((record (malebolge-mail--act-record
                 "01JCZ-20261030T140512345Z" nil nil "dismissed"
                 nil nil "ok" "malebolge" "T")))
    (should (eq (alist-get 'line record) :null))
    (should (eq (alist-get 'message_id record) :null))
    (should (eq (alist-get 'from record) :null))
    (should (eq (alist-get 'to record) :null))
    (should (equal (json-serialize record)
                   (concat
                    "{\"version\":1,"
                    "\"time\":\"T\","
                    "\"plan\":\"01JCZ-20261030T140512345Z\","
                    "\"line\":null,"
                    "\"message_id\":null,"
                    "\"act\":\"dismissed\","
                    "\"from\":null,"
                    "\"to\":null,"
                    "\"result\":\"ok\","
                    "\"via\":\"malebolge\"}")))))

(ert-deftest malebolge-mail-append-act-appends-one-line ()
  "Each append adds one JSON line to the acts file, outside the plans dir."
  (malebolge-mail-test--with-plans-dir dir
    (let ((first (malebolge-mail-test--rec
                  1 "m1@example.com" "move" "Archive" "ok"))
          (second (malebolge-mail-test--rec
                   2 "m3@example.com" "move" "deduction/fy15" "ok")))
      (should (equal (expand-file-name (malebolge-mail--acts-file))
                     (malebolge-mail-test--acts-file)))
      (malebolge-mail--append-act first)
      (malebolge-mail--append-act second)
      (let ((lines (malebolge-mail-test--file-lines
                    (malebolge-mail-test--acts-file))))
        (should (= 2 (length lines)))
        (should (equal (malebolge-mail-test--parse-json-line (nth 0 lines))
                       first))
        (should (equal (malebolge-mail-test--parse-json-line (nth 1 lines))
                       second)))
      (should (equal (directory-files dir) '("." ".."))))))

(ert-deftest malebolge-mail-append-act-warns-without-signalling ()
  "A failed append is a `display-warning' for `malebolge-mail', not an error."
  (let* ((blocker (make-temp-file "malebolge-mail-test-blocker" nil ".txt"))
         (malebolge-mail-plans-directory nil)
         (malebolge-mail-acts-directory (expand-file-name "sub" blocker))
         (warnings nil))
    (unwind-protect
        (progn
          (cl-letf (((symbol-function 'display-warning)
                     (lambda (&rest args) (push args warnings))))
            (should-not
             (malebolge-mail--append-act
              (malebolge-mail-test--rec 1 "m1@example.com" "move"
                                        "Archive" "ok"))))
          (should warnings)
          (should (eq (car (car warnings)) 'malebolge-mail)))
      (ignore-errors (delete-file blocker)))))

(ert-deftest malebolge-mail-refresh-keeps-line-and-rerenders-status ()
  "`g' re-reads the log and keeps point on the same line heading."
  (malebolge-mail-test--with-plans-dir dir
    (let* ((plan (malebolge-mail-test--golden))
           (id (alist-get 'id plan))
           (file (malebolge-mail-test--write-plan dir plan))
           (buffer (malebolge-mail--show file plan)))
      (unwind-protect
          (with-current-buffer buffer
            (let ((heading (malebolge-mail-test--buffer-heading 3)))
              (should heading)
              (should (string-match-p ":not_applied:" (cdr heading)))
              (goto-char (car heading))
              (malebolge-mail--append-act
               (list (cons 'version 1)
                     (cons 'time "2026-10-30T14:20:03.120Z")
                     (cons 'plan id)
                     (cons 'line 3)
                     (cons 'message_id "m4@example.org")
                     (cons 'act "mark_read")
                     (cons 'from "INBOX")
                     (cons 'to :null)
                     (cons 'result "ok")
                     (cons 'via "malebolge")))
              (malebolge-mail-refresh)
              (should (equal (get-text-property (point) 'malebolge-mail-line)
                             3))
              (let ((after (malebolge-mail-test--buffer-heading 3)))
                (should after)
                (should (string-match-p ":applied:" (cdr after))))))
        (when (buffer-live-p buffer) (kill-buffer buffer))))))

;;; Review fixes (F-1..F-10, phase-05-fixes.md)

(defvar malebolge-mail-test--pwned nil
  "Set by plan text if Babel evaluation ever runs.")

;; Babel support for the inline block the F-2 test plants.  Loading it makes
;; the red run execute the block instead of failing for want of a language.
(require 'ob-emacs-lisp nil t)

(defun malebolge-mail-test--message-of (plan number index)
  "Message INDEX of PLAN's line NUMBER."
  (nth index (alist-get 'messages (malebolge-mail-test--plan-line plan number))))

(defun malebolge-mail-test--update-message (plan number index function)
  "Replace message INDEX of line NUMBER in PLAN with (FUNCTION MESSAGE)."
  (let* ((line (malebolge-mail-test--plan-line plan number))
         (messages (alist-get 'messages line)))
    (setcar (nthcdr index messages)
            (funcall function (copy-tree (nth index messages))))
    plan))

(defun malebolge-mail-test--replace-line (plan number line)
  "Replace PLAN's line NUMBER with LINE."
  (let ((old (malebolge-mail-test--plan-line plan number)))
    (setf (alist-get 'lines plan)
          (mapcar (lambda (candidate) (if (eq candidate old) line candidate))
                  (alist-get 'lines plan)))
    plan))

;;; F-1: org never opens plan text, only the renderer's links

(ert-deftest malebolge-mail-open-at-point-refuses-plan-text ()
  "`org-open-at-point' refuses plan text and follows only renderer links."
  (malebolge-mail-test--with-plans-dir dir
    (let* ((plan (malebolge-mail-test--golden))
           (line (malebolge-mail-test--plan-line plan 1))
           (message (malebolge-mail-test--message-of plan 1 0)))
      (setf (alist-get 'rationale line) "see https://evil.example/x")
      (setf (alist-get 'email (alist-get 'from message)) "file:/etc/hostname")
      (let ((file (malebolge-mail-test--write-plan dir plan))
            (browsed nil) (visited nil) (gnus nil))
        (let ((buffer (malebolge-mail--show file plan)))
          (unwind-protect
              (with-current-buffer buffer
                (cl-letf (((symbol-function 'browse-url)
                           (lambda (&rest args) (push args browsed)))
                          ((symbol-function 'find-file)
                           (lambda (&rest args) (push args visited)))
                          ((symbol-function 'find-file-noselect)
                           (lambda (&rest args) (push args visited)))
                          ((symbol-function 'org-gnus-follow-link)
                           (lambda (&rest args) (push args gnus))))
                  ;; (a) a rationale's plain URL
                  (goto-char (point-min))
                  (should (search-forward "https://evil.example/x" nil t))
                  (goto-char (match-beginning 0))
                  (should-error (org-open-at-point) :type 'user-error)
                  (should-error (org-open-at-point 'in-emacs) :type 'user-error)
                  ;; (b) a sender's angle-address
                  (goto-char (point-min))
                  (should (search-forward "<file:/etc/hostname>" nil t))
                  (goto-char (match-beginning 0))
                  (should-error (org-open-at-point) :type 'user-error)
                  (should-error (org-open-at-point 'in-emacs) :type 'user-error)
                  (should-not browsed)
                  (should-not visited)
                  (should-not gnus)
                  ;; (c) the renderer's own link still follows
                  (let ((position (malebolge-mail-test--first-link-position)))
                    (should position)
                    (goto-char position)
                    (let ((property (get-text-property
                                     position 'malebolge-mail-link)))
                      (org-open-at-point)
                      (should (equal gnus
                                     (list (list (car property)
                                                 (cdr property)))))))
                  (should-not browsed)
                  (should-not visited)))
            (when (buffer-live-p buffer) (kill-buffer buffer))))))))

;;; F-2: inline Babel never runs from plan text

(ert-deftest malebolge-mail-plan-mode-refuses-babel-evaluation ()
  "A `src_emacs-lisp' in the rationale is never evaluated."
  (malebolge-mail-test--with-plans-dir dir
    (let* ((plan (malebolge-mail-test--golden))
           (line (malebolge-mail-test--plan-line plan 1)))
      (setf (alist-get 'rationale line)
            "x src_emacs-lisp{(setq malebolge-mail-test--pwned t)}")
      (let ((file (malebolge-mail-test--write-plan dir plan)))
        (setq malebolge-mail-test--pwned nil)
        ;; Even with the global answer saying yes, the buffer refuses.
        ;; Bound outside the buffer: a `let' inside would bind its local value.
        (let* ((org-confirm-babel-evaluate nil)
               (buffer (malebolge-mail--show file plan)))
          (unwind-protect
              (with-current-buffer buffer
                (goto-char (point-min))
                (should (search-forward "src_emacs-lisp{" nil t))
                (goto-char (match-beginning 0))
                (should-error (org-ctrl-c-ctrl-c) :type 'user-error)
                (should-not malebolge-mail-test--pwned))
            (when (buffer-live-p buffer) (kill-buffer buffer))))))))

;;; F-5: `g' finds the line from the enclosing heading

(ert-deftest malebolge-mail-refresh-keeps-line-from-row ()
  "`g' with point on a row returns to that row's heading."
  (malebolge-mail-test--with-plans-dir dir
    (let* ((plan (malebolge-mail-test--golden))
           (file (malebolge-mail-test--write-plan dir plan))
           (buffer (malebolge-mail--show file plan)))
      (unwind-protect
          (with-current-buffer buffer
            (let ((heading (malebolge-mail-test--buffer-heading 1)))
              (should heading)
              (goto-char (car heading))
              (should (search-forward "Alice Example" nil t))
              (goto-char (match-beginning 0))
              (should-not (get-text-property (point) 'malebolge-mail-line))
              (malebolge-mail-refresh)
              (should (equal (get-text-property (point) 'malebolge-mail-line) 1))
              (should (looking-at-p "\\* "))))
        (when (buffer-live-p buffer) (kill-buffer buffer))))))

;;; F-6: the reader demands each nullable key and matches targets to actions

(ert-deftest malebolge-mail-plan-of-requires-nullable-keys ()
  "A missing, `[]' or `{}' value is refused where a key must be present."
  (malebolge-mail-test--with-plans-dir dir
    (cl-flet ((refuse (plan)
                (malebolge-mail-test--expect-invalid
                 plan (malebolge-mail-test--plan-file dir plan))))
      ;; target
      (let ((plan (malebolge-mail-test--golden)))
        (malebolge-mail-test--replace-line
         plan 1
         (assq-delete-all 'target
                          (copy-tree (malebolge-mail-test--plan-line plan 1))))
        (refuse plan))
      (let ((plan (malebolge-mail-test--golden)))
        (setf (alist-get 'target (malebolge-mail-test--plan-line plan 1)) nil)
        (refuse plan))
      ;; withheld
      (let ((plan (malebolge-mail-test--golden)))
        (malebolge-mail-test--update-message
         plan 1 0 (lambda (message) (assq-delete-all 'withheld message)))
        (refuse plan))
      (let ((plan (malebolge-mail-test--golden)))
        (setf (alist-get 'withheld (malebolge-mail-test--message-of plan 1 0))
              nil)
        (refuse plan))
      ;; from
      (let ((plan (malebolge-mail-test--golden)))
        (malebolge-mail-test--update-message
         plan 1 0 (lambda (message) (assq-delete-all 'from message)))
        (refuse plan))
      (let ((plan (malebolge-mail-test--golden)))
        (setf (alist-get 'from (malebolge-mail-test--message-of plan 1 0)) nil)
        (refuse plan))
      ;; from.name
      (let ((plan (malebolge-mail-test--golden)))
        (malebolge-mail-test--update-message
         plan 1 0
         (lambda (message)
           (let ((from (copy-tree (alist-get 'from message))))
             (setf (alist-get 'from message) (assq-delete-all 'name from)))
           message))
        (refuse plan))
      (let ((plan (malebolge-mail-test--golden)))
        (setf (alist-get 'name
                         (alist-get 'from
                                    (malebolge-mail-test--message-of plan 1 0)))
              nil)
        (refuse plan))
      ;; subject
      (let ((plan (malebolge-mail-test--golden)))
        (malebolge-mail-test--update-message
         plan 1 0 (lambda (message) (assq-delete-all 'subject message)))
        (refuse plan))
      (let ((plan (malebolge-mail-test--golden)))
        (setf (alist-get 'subject (malebolge-mail-test--message-of plan 1 0)) nil)
        (refuse plan))
      ;; rationale: on an action line and on the none line
      (let ((plan (malebolge-mail-test--golden)))
        (malebolge-mail-test--replace-line
         plan 1
         (assq-delete-all 'rationale
                          (copy-tree (malebolge-mail-test--plan-line plan 1))))
        (refuse plan))
      (let ((plan (malebolge-mail-test--golden)))
        (setf (alist-get 'rationale (malebolge-mail-test--plan-line plan 1)) nil)
        (refuse plan))
      (let ((plan (malebolge-mail-test--golden)))
        (malebolge-mail-test--replace-line
         plan 8
         (assq-delete-all 'rationale
                          (copy-tree (malebolge-mail-test--plan-line plan 8))))
        (refuse plan))
      (let ((plan (malebolge-mail-test--golden)))
        (setf (alist-get 'rationale (malebolge-mail-test--plan-line plan 8)) nil)
        (refuse plan)))))

(ert-deftest malebolge-mail-plan-of-target-matches-action ()
  "A target is present exactly for move, archive and delete lines."
  (malebolge-mail-test--with-plans-dir dir
    (cl-flet ((refuse (plan)
                (malebolge-mail-test--expect-invalid
                 plan (malebolge-mail-test--plan-file dir plan))))
      ;; a target on a mark_read line
      (let ((plan (malebolge-mail-test--golden)))
        (setf (alist-get 'target (malebolge-mail-test--plan-line plan 3))
              (copy-tree (alist-get 'target
                                    (malebolge-mail-test--plan-line plan 2))))
        (refuse plan))
      ;; move, archive and delete without one
      (dolist (number '(1 2 7))
        (let ((plan (malebolge-mail-test--golden)))
          (setf (alist-get 'target (malebolge-mail-test--plan-line plan number))
                :null)
          (refuse plan))))))

(ert-deftest malebolge-mail-plan-of-rationale-null-only-on-none ()
  "Only the none line has a null rationale; it has no string either."
  (malebolge-mail-test--with-plans-dir dir
    (cl-flet ((refuse (plan)
                (malebolge-mail-test--expect-invalid
                 plan (malebolge-mail-test--plan-file dir plan))))
      (let ((plan (malebolge-mail-test--golden)))
        (setf (alist-get 'rationale (malebolge-mail-test--plan-line plan 8))
              "a reason")
        (refuse plan))
      (let ((plan (malebolge-mail-test--golden)))
        (setf (alist-get 'rationale (malebolge-mail-test--plan-line plan 1))
              :null)
        (refuse plan)))))

(ert-deftest malebolge-mail-plan-of-one-last-none-line ()
  "At most one none line is allowed, and it is the last line."
  (malebolge-mail-test--with-plans-dir dir
    (cl-flet ((refuse (plan)
                (malebolge-mail-test--expect-invalid
                 plan (malebolge-mail-test--plan-file dir plan))))
      ;; two none lines
      (let* ((plan (malebolge-mail-test--golden))
             (extra (copy-tree (malebolge-mail-test--plan-line plan 8))))
        (setf (alist-get 'line extra) 9)
        (setf (alist-get 'lines plan)
              (append (alist-get 'lines plan) (list extra)))
        (refuse plan))
      ;; the none line is not last
      (let* ((plan (malebolge-mail-test--golden))
             (lines (alist-get 'lines plan))
             (none (malebolge-mail-test--plan-line plan 8))
             (others (cl-remove-if (lambda (line) (eq line none)) lines))
             (reordered (cons none others)))
        (cl-loop for line in reordered
                 for index from 1
                 do (setf (alist-get 'line line) index))
        (setf (alist-get 'lines plan) reordered)
        (refuse plan)))))

(ert-deftest malebolge-mail-plan-of-refuses-bad-withheld-reason ()
  "A withheld reason is one of the four the daemon writes."
  (malebolge-mail-test--with-plans-dir dir
    (let* ((plan (malebolge-mail-test--golden))
           (withheld (alist-get 'withheld
                                (malebolge-mail-test--message-of plan 7 0))))
      (setf (alist-get 'reason withheld) "spam")
      (malebolge-mail-test--expect-invalid
       plan (malebolge-mail-test--plan-file dir plan)))))

;;; F-7: the mode turns off display tricks

(ert-deftest malebolge-mail-plan-mode-hardens-display ()
  "Entities, emphasis hiding and bidi are off in a plan buffer."
  (malebolge-mail-test--with-plans-dir dir
    (let* ((plan (malebolge-mail-test--golden))
           (file (malebolge-mail-test--write-plan dir plan)))
      (let ((org-pretty-entities t)
            (org-hide-emphasis-markers t)
            (bidi-paragraph-direction 'right-to-left))
        (let ((buffer (malebolge-mail--show file plan)))
          (unwind-protect
              (with-current-buffer buffer
                (should-not org-pretty-entities)
                (should-not org-hide-emphasis-markers)
                (should (eq bidi-paragraph-direction 'left-to-right)))
            (when (buffer-live-p buffer) (kill-buffer buffer))))))))

;;; F-8: operator hooks on the parent modes do not run

(ert-deftest malebolge-mail-show-skips-operator-mode-hooks ()
  "`org-mode-hook', `outline-mode-hook' and `text-mode-hook' are silent."
  (malebolge-mail-test--with-plans-dir dir
    (let* ((plan (malebolge-mail-test--golden))
           (file (malebolge-mail-test--write-plan dir plan))
           (called nil)
           (org-mode-hook (list (lambda () (setq called t))))
           (outline-mode-hook (list (lambda () (setq called t))))
           (text-mode-hook (list (lambda () (setq called t)))))
      (let ((buffer (malebolge-mail--show file plan)))
        (unwind-protect
            (should-not called)
          (when (buffer-live-p buffer) (kill-buffer buffer)))))))

;;; F-9: labels carry the raw created_at

(ert-deftest malebolge-mail-plan-label-keeps-milliseconds ()
  "Two plans in the same minute get distinct labels."
  (let ((older (malebolge-mail-test--plan-with
                "AA-20261101T000000100Z" "CONV"
                "2026-11-01T00:00:00.100Z"))
        (newer (malebolge-mail-test--plan-with
                "BB-20261101T000000900Z" "CONV"
                "2026-11-01T00:00:00.900Z")))
    (should (string-match-p "2026-11-01T00:00:00\\.900Z"
                            (malebolge-mail--plan-label newer)))
    (should (string-match-p "2026-11-01T00:00:00\\.100Z"
                            (malebolge-mail--plan-label older)))
    (should-not (equal (malebolge-mail--plan-label newer)
                       (malebolge-mail--plan-label older)))))

;;; PHASE-06: staging a plan line in Gnus, capturing acts
;;
;; Gnus is stubbed: the libraries load (they ship with Emacs) but nothing
;; starts Gnus or touches IMAP.  The stubs mirror Gnus 31.1's signatures:
;; `gnus-group-read-ephemeral-group' (gnus-group.el), `gnus-summary-limit',
;; `gnus-summary-mark-article', `gnus-summary-set-process-mark' and
;; `gnus-summary-move-article' (gnus-sum.el), `gnus-activate-group'
;; (gnus-start.el), `gnus-alive-p' (gnus-util.el).  The summary buffer holds
;; the real data shapes: `gnus-newsgroup-selection' is an nnselect artlist
;; (so the real `nnselect-article-group' / `-number' run), and
;; `gnus-newsgroup-data' holds `gnus-data-make' entries over
;; `make-full-mail-header' headers.

(require 'gnus-sum)
(require 'nnselect)

(defvar malebolge-mail--staged)
(defvar malebolge-mail--via)
(defvar malebolge-mail--pushing)

(defconst malebolge-mail-test--plan-id "01JC8Z-20261030T140512345Z"
  "Id of the golden plan (basic.json).")

(defvar malebolge-mail-test--calls nil
  "Stubbed Gnus calls, newest first.")
(defvar malebolge-mail-test--specs nil
  "The summary the ephemeral-group stub builds: (MESSAGE-ID GROUP UID) each.
The article number of a spec is its 1-based position.")
(defvar malebolge-mail-test--summary nil
  "The latest summary buffer the ephemeral-group stub made.")
(defvar malebolge-mail-test--summaries nil
  "Every summary buffer the ephemeral-group stub made, for cleanup.")
(defvar malebolge-mail-test--movable :all
  "Articles the `gnus-summary-move-article' stub moves: `:all' or a list.")

(defun malebolge-mail-test--summary-buffer (group specs)
  "A summary buffer for GROUP over SPECS, with Gnus's real data shapes.
It is named as Gnus names it."
  (with-current-buffer (generate-new-buffer (gnus-summary-buffer-name group))
    (setq-local gnus-newsgroup-name group)
    (setq-local gnus-newsgroup-selection
                (vconcat (mapcar (lambda (spec) (vector (nth 1 spec) (nth 2 spec) 0))
                                 specs)))
    (setq-local gnus-newsgroup-articles (number-sequence 1 (length specs)))
    (setq-local gnus-newsgroup-processable nil)
    ;; Summary order is the reverse of article order.
    (setq-local gnus-newsgroup-data
                (reverse
                 (cl-loop for spec in specs
                          for number from 1
                          collect (gnus-data-make
                                   number gnus-unread-mark 1
                                   (make-full-mail-header
                                    number "subject" "from" "date"
                                    (format "<%s>" (car spec)))
                                   0))))
    (current-buffer)))

(defun malebolge-mail-test--stub-open (group _method &optional _activate
                                             _quit-config _request-only
                                             _select-articles parameters
                                             _number)
  "Stand-in for `gnus-group-read-ephemeral-group'.
Like `gnus-summary-setup-buffer', it reuses an existing summary buffer
unchanged."
  (push (list 'open group parameters) malebolge-mail-test--calls)
  (when malebolge-mail-test--specs
    (let* ((name (concat "nnselect:" group))
           (existing (get-buffer (gnus-summary-buffer-name name))))
      (set-buffer
       (or existing
           (let ((buffer (malebolge-mail-test--summary-buffer
                          name malebolge-mail-test--specs)))
             (push buffer malebolge-mail-test--summaries)
             (setq malebolge-mail-test--summary buffer))))
      name)))

(defun malebolge-mail-test--stub-move (&optional n to-newsgroup select-method
                                                 _action)
  "Stand-in for `gnus-summary-move-article': run the move hook per article."
  (push (list 'move n to-newsgroup) malebolge-mail-test--calls)
  (dolist (article gnus-newsgroup-processable)
    (when (or (eq malebolge-mail-test--movable :all)
              (memq article malebolge-mail-test--movable))
      (run-hook-with-args 'gnus-summary-article-move-hook
                          'move
                          (gnus-data-header (gnus-data-find article))
                          gnus-newsgroup-name to-newsgroup select-method))))

(defmacro malebolge-mail-test--with-gnus (specs alive &rest body)
  "Run BODY in a fresh plans directory with Gnus stubbed.
SPECS is the summary `gnus-group-read-ephemeral-group' will build (nil:
it opens nothing); ALIVE is what `gnus-alive-p' answers."
  (declare (indent 2) (debug t))
  `(malebolge-mail-test--with-plans-dir _dir
     (let ((malebolge-mail-test--calls nil)
           (malebolge-mail-test--summary nil)
           (malebolge-mail-test--summaries nil)
           (malebolge-mail-test--movable :all)
           (malebolge-mail-test--specs ,specs)
           (malebolge-mail--staged nil)
           (malebolge-mail--via nil)
           (malebolge-mail--pushing nil)
           (malebolge-mail-server "fastmail"))
       (cl-letf (((symbol-function 'gnus-alive-p) (lambda () ,alive))
                 ((symbol-function 'message) #'ignore)
                 ((symbol-function 'gnus-group-read-ephemeral-group)
                  #'malebolge-mail-test--stub-open)
                 ((symbol-function 'gnus-summary-limit)
                  (lambda (articles &optional _pop)
                    (push (list 'limit articles) malebolge-mail-test--calls)))
                 ((symbol-function 'gnus-summary-mark-article)
                  (lambda (&optional article mark _no-expire)
                    (push (list 'mark article mark) malebolge-mail-test--calls)))
                 ((symbol-function 'gnus-summary-set-process-mark)
                  (lambda (article)
                    (push article gnus-newsgroup-processable)
                    (push (list 'process article) malebolge-mail-test--calls)))
                 ((symbol-function 'gnus-activate-group)
                  (lambda (group &optional _scan _dont-check _method _sub)
                    (push (list 'activate group) malebolge-mail-test--calls)
                    '(1 . 0)))
                 ((symbol-function 'gnus-summary-move-article)
                  #'malebolge-mail-test--stub-move))
         (unwind-protect
             (progn ,@body)
           (mapc #'kill-buffer
                 (cl-remove-if-not #'buffer-live-p
                                   malebolge-mail-test--summaries))
           (remove-hook 'gnus-summary-article-move-hook #'malebolge-mail--on-move)
           (advice-remove 'nnselect-push-info #'malebolge-mail--bind-pushing)
           (advice-remove 'gnus-request-set-mark #'malebolge-mail--on-set-mark))))))

(defun malebolge-mail-test--calls (kind)
  "Stubbed calls of KIND so far, oldest first, without the KIND."
  (mapcar #'cdr
          (nreverse (cl-remove-if-not (lambda (call) (eq (car call) kind))
                                      (copy-sequence malebolge-mail-test--calls)))))

(defun malebolge-mail-test--open-line (number)
  "Run `malebolge-mail-open-line' on line NUMBER of the golden plan.
It runs in the plan buffer, point on the line's heading."
  (let ((buffer (malebolge-mail--show "/nonexistent/plan.json"
                                      (malebolge-mail-test--golden))))
    (unwind-protect
        (with-current-buffer buffer
          (malebolge-mail--goto-heading number)
          (call-interactively #'malebolge-mail-open-line))
      (kill-buffer buffer))))

(defun malebolge-mail-test--acts ()
  "The golden plan's act records, each as (MESSAGE-ID ACT FROM TO RESULT VIA)."
  (mapcar (lambda (record)
            (mapcar (lambda (key) (alist-get key record))
                    '(message_id act from to result via)))
          (malebolge-mail--read-acts malebolge-mail-test--plan-id)))

(defun malebolge-mail-test--sorted (list)
  "LIST sorted by printed form, for order-free comparison."
  (sort (copy-sequence list)
        (lambda (a b) (string< (format "%S" a) (format "%S" b)))))

(defun malebolge-mail-test--staged-entries (group)
  "Entries of the staged table for GROUP, sorted."
  (malebolge-mail-test--sorted (nth 2 (cdr (assoc group malebolge-mail--staged)))))

(defconst malebolge-mail-test--line-1-specs
  '(("m2@example.com" "nnimap+fastmail:deduction/fy15" 77)
    ("m1@example.com" "nnimap+fastmail:INBOX" 3001)
    ("other@example.com" "nnimap+fastmail:INBOX" 5))
  "Line 1 (archive to Archive): both messages present, in article order.")

(defconst malebolge-mail-test--line-1-group
  (concat "nnselect:malebolge-" malebolge-mail-test--plan-id "-1")
  "The group name the stub returns for line 1.")

(defconst malebolge-mail-test--line-1-entries
  '(("m1@example.com" 2 "nnimap+fastmail:INBOX" 3001)
    ("m2@example.com" 1 "nnimap+fastmail:deduction/fy15" 77))
  "Staged entries for `malebolge-mail-test--line-1-specs'.")

;;; VT-1: the query, the group spec, classification, set-mark mapping

(ert-deftest malebolge-mail--query-emits-raw-imap-for-one-to-three-ids ()
  (should (equal (malebolge-mail--query '("a@x"))
                 "HEADER Message-ID \"<a@x>\""))
  (should (equal (malebolge-mail--query '("a@x" "b@x"))
                 (concat "OR HEADER Message-ID \"<a@x>\""
                         " HEADER Message-ID \"<b@x>\"")))
  (should (equal (malebolge-mail--query '("a@x" "b@x" "c@x"))
                 (concat "OR OR HEADER Message-ID \"<a@x>\""
                         " HEADER Message-ID \"<b@x>\""
                         " HEADER Message-ID \"<c@x>\""))))

(ert-deftest malebolge-mail--query-refuses-unusable-ids-and-empty-list ()
  "Message-IDs are sender-chosen: the builder re-checks every one."
  (dolist (bad '("" "a b" "a\"b" "a\\b" "<a@x>" "a>b" "/a@x" "a\nb"))
    (should-error (malebolge-mail--query (list "ok@x" bad)) :type 'error))
  (should-error (malebolge-mail--query nil) :type 'error)
  ;; Negative control: a usable id passes the same path.
  (should (stringp (malebolge-mail--query '("ok@x")))))

(ert-deftest malebolge-mail--query-and-group-spec-from-fixture-line ()
  "The group spec is the union of the messages' mailboxes, first seen first."
  (let ((line (malebolge-mail-test--plan-line (malebolge-mail-test--golden) 1)))
    (should (equal (malebolge-mail--group-spec line "fastmail")
                   '(("nnimap:fastmail"
                      "nnimap+fastmail:INBOX"
                      "nnimap+fastmail:deduction/fy15"))))
    (should (equal (malebolge-mail--query
                    (mapcar (lambda (m) (alist-get 'message_id m))
                            (alist-get 'messages line)))
                   (concat "OR HEADER Message-ID \"<m1@example.com>\""
                           " HEADER Message-ID \"<m2@example.com>\"")))))

(ert-deftest malebolge-mail--staged-classify-stages-exact-snapshot-matches ()
  (let* ((line (malebolge-mail-test--plan-line (malebolge-mail-test--golden) 1))
         (result (malebolge-mail--classify
                  line
                  '((1 "m2@example.com" "nnimap+fastmail:deduction/fy15" 77)
                    (2 "m1@example.com" "nnimap+fastmail:INBOX" 3001)
                    (3 "other@example.com" "nnimap+fastmail:INBOX" 5))
                  "fastmail")))
    (should (equal (malebolge-mail-test--sorted (plist-get result :staged))
                   malebolge-mail-test--line-1-entries))
    (should (equal (sort (copy-sequence (plist-get result :shown)) #'<) '(1 2)))
    (should-not (plist-get result :ambiguous))
    (should-not (plist-get result :not-found))))

(ert-deftest malebolge-mail--staged-classify-ambiguous-and-not-found ()
  "A same-group duplicate and an out-of-snapshot match stage nothing."
  (let* ((line (malebolge-mail-test--plan-line (malebolge-mail-test--golden) 1))
         (result (malebolge-mail--classify
                  line
                  '((1 "m1@example.com" "nnimap+fastmail:INBOX" 10)
                    (2 "m1@example.com" "nnimap+fastmail:INBOX" 11)
                    (3 "m2@example.com" "nnimap+fastmail:Trash" 12)
                    ;; Same id, but only the prefix of the server differs.
                    (4 "m2@example.com" "nnimap+other:INBOX" 13))
                  "fastmail")))
    (should-not (plist-get result :staged))
    (should (equal (sort (copy-sequence (plist-get result :shown)) #'<)
                   '(1 2 3 4)))
    (should (= 4 (length (plist-get result :ambiguous))))
    ;; Ambiguous is not not_found.
    (should-not (plist-get result :not-found)))
  (let ((line (malebolge-mail-test--plan-line (malebolge-mail-test--golden) 1)))
    (should (equal (plist-get (malebolge-mail--classify line nil "fastmail")
                              :not-found)
                   '("m1@example.com" "m2@example.com")))))

(ert-deftest malebolge-mail--staged-classify-keeps-one-of-two-groups ()
  "A message in two snapshot groups stages once per group."
  (let* ((line (malebolge-mail-test--plan-line (malebolge-mail-test--golden) 1))
         (result (malebolge-mail--classify
                  line
                  '((1 "m2@example.com" "nnimap+fastmail:INBOX" 1)
                    (2 "m2@example.com" "nnimap+fastmail:deduction/fy15" 2))
                  "fastmail")))
    (should (= 2 (length (plist-get result :staged))))
    (should (equal (plist-get result :not-found) '("m1@example.com")))))

(ert-deftest malebolge-mail--set-mark-acts-maps-the-four-marks ()
  (should (equal (malebolge-mail--set-mark-acts
                  '(((3748) add (read)) ((3748) del (read))
                    ((3748) add (tick)) ((3748) del (tick))))
                 '((3748 . "mark_read") (3748 . "mark_unread")
                   (3748 . "flag") (3748 . "unflag"))))
  ;; Ranges are uncompressed; several marks in one delta each map.
  (should (equal (malebolge-mail--set-mark-acts
                  '((((1 . 3) 7) add (read tick))))
                 '((1 . "mark_read") (2 . "mark_read") (3 . "mark_read")
                   (7 . "mark_read") (1 . "flag") (2 . "flag") (3 . "flag")
                   (7 . "flag")))))

(ert-deftest malebolge-mail--set-mark-acts-ignores-set-and-other-marks ()
  (should-not (malebolge-mail--set-mark-acts
               '(((3748) set (read tick)) ((3748) add (dormant))
                 ((3748) del (expire)) ((3748) add (seen))))))

;;; VT-2: open-line stages by Message-ID

(ert-deftest malebolge-mail-open-line-stages-by-message-id-in-malebolge-mail--staged ()
  (malebolge-mail-test--with-gnus malebolge-mail-test--line-1-specs t
    (malebolge-mail-test--open-line 1)
    ;; Opened the right group, with the raw IMAP query and the union of groups.
    (let* ((open (car (malebolge-mail-test--calls 'open)))
           (params (nth 1 open))
           (args (alist-get 'nnselect-args
                            (alist-get 'nnselect-specs params))))
      (should (equal (car open)
                     (concat "malebolge-" malebolge-mail-test--plan-id "-1")))
      (should (equal (alist-get 'query (alist-get 'search-query-spec args))
                     (malebolge-mail--query '("m1@example.com" "m2@example.com"))))
      (should (equal (alist-get 'search-group-spec args)
                     '(("nnimap:fastmail" "nnimap+fastmail:INBOX"
                        "nnimap+fastmail:deduction/fy15"))))
      (should (eq (alist-get 'nnselect-function
                             (alist-get 'nnselect-specs params))
                  'gnus-search-run-query))
      (should (assq 'nnselect-artlist params)))
    ;; The table maps the returned group to (PLAN-ID LINE ENTRIES).
    (let ((staged (cdr (assoc malebolge-mail-test--line-1-group
                              malebolge-mail--staged))))
      (should (equal (car staged) malebolge-mail-test--plan-id))
      (should (= 1 (alist-get 'line (nth 1 staged)))))
    (should (equal (malebolge-mail-test--staged-entries
                    malebolge-mail-test--line-1-group)
                   malebolge-mail-test--line-1-entries))
    ;; Limited to exactly the line's articles; the third is not shown.
    (should (equal (sort (copy-sequence (car (car (malebolge-mail-test--calls 'limit))))
                         #'<)
                   '(1 2)))
    ;; An archive line process-marks the staged ARTICLES, not summary positions.
    (should (equal (malebolge-mail-test--sorted
                    (malebolge-mail-test--calls 'process))
                   '((1) (2))))
    (should-not (malebolge-mail-test--calls 'mark))
    (should-not (malebolge-mail-test--acts))
    ;; The staged-summary keymap is on, in the summary only.
    (should (buffer-local-value 'malebolge-mail-staged-mode
                                malebolge-mail-test--summary))
    (should-not malebolge-mail-staged-mode)))

(ert-deftest malebolge-mail-open-line-stages-the-mark-per-article ()
  "Each action's mark lands on the staged article, whatever the summary order."
  (dolist (case '((3 ("m4@example.org" "nnimap+fastmail:INBOX" 9) mark-read)
                  (4 ("m5@example.com" "nnimap+fastmail:INBOX" 9) mark-unread)
                  (5 ("m6@example.com" "nnimap+fastmail:INBOX" 9) flag)
                  (6 ("m7@example.com" "nnimap+fastmail:INBOX" 9) unflag)
                  (7 ("e81f.alert@anz-secure.co" "nnimap+fastmail:INBOX" 9) delete)))
    (let ((number (nth 0 case)) (spec (nth 1 case)) (kind (nth 2 case)))
      (malebolge-mail-test--with-gnus
          (list '("pad@example.com" "nnimap+fastmail:INBOX" 1) spec
                '("pad2@example.com" "nnimap+fastmail:INBOX" 2))
          t
        (malebolge-mail-test--open-line number)
        (pcase kind
          ('mark-read (should (equal (malebolge-mail-test--calls 'mark)
                                     (list (list 2 gnus-del-mark)))))
          ((or 'mark-unread 'unflag)
           (should (equal (malebolge-mail-test--calls 'mark)
                          (list (list 2 gnus-unread-mark)))))
          ('flag (should (equal (malebolge-mail-test--calls 'mark)
                                (list (list 2 gnus-ticked-mark)))))
          ('delete (should (equal (malebolge-mail-test--calls 'process) '((2))))))
        (unless (eq kind 'delete)
          (should-not (malebolge-mail-test--calls 'process)))
        (should (equal (car (car (malebolge-mail-test--calls 'limit))) '(2)))))))

(ert-deftest malebolge-mail-open-line-logs-not_found-for-a-missing-message ()
  "A message with no article logs not_found; the present one is staged."
  (malebolge-mail-test--with-gnus
      '(("m1@example.com" "nnimap+fastmail:INBOX" 3001))
      t
    (malebolge-mail-test--open-line 1)
    (should (equal (malebolge-mail-test--staged-entries
                    malebolge-mail-test--line-1-group)
                   '(("m1@example.com" 1 "nnimap+fastmail:INBOX" 3001))))
    ;; Archive lines log the act `move', to the target, from null.
    (should (equal (malebolge-mail-test--acts)
                   '(("m2@example.com" "move" :null "Archive"
                      "not_found" "malebolge"))))))

(ert-deftest malebolge-mail-open-line-logs-not_found-for-a-flag-line ()
  "Non-move lines log their own action, with no target."
  (malebolge-mail-test--with-gnus '(("pad@example.com" "nnimap+fastmail:INBOX" 1)) t
    (malebolge-mail-test--open-line 5)
    (should (equal (malebolge-mail-test--acts)
                   '(("m6@example.com" "flag" :null :null
                      "not_found" "malebolge"))))
    (should-not (malebolge-mail-test--calls 'mark))))

(ert-deftest malebolge-mail-open-line-nil-group-logs-not_found-for-all ()
  "Gnus opening nothing is no articles found: all not_found, nothing staged."
  (malebolge-mail-test--with-gnus nil t
    (malebolge-mail-test--open-line 1)
    (should-not malebolge-mail--staged)
    (should-not (malebolge-mail-test--calls 'limit))
    (should (equal (malebolge-mail-test--sorted (malebolge-mail-test--acts))
                   '(("m1@example.com" "move" :null "Archive"
                      "not_found" "malebolge")
                     ("m2@example.com" "move" :null "Archive"
                      "not_found" "malebolge"))))))

(ert-deftest malebolge-mail-open-line-extra-matches-stage-and-log-nothing ()
  "A same-group duplicate and an out-of-snapshot match are shown only."
  (malebolge-mail-test--with-gnus
      '(("m1@example.com" "nnimap+fastmail:INBOX" 10)
        ("m1@example.com" "nnimap+fastmail:INBOX" 11)
        ("m2@example.com" "nnimap+fastmail:Trash" 12))
      t
    (malebolge-mail-test--open-line 1)
    (should-not (malebolge-mail-test--staged-entries
                 malebolge-mail-test--line-1-group))
    (should (assoc malebolge-mail-test--line-1-group malebolge-mail--staged))
    (should (equal (sort (copy-sequence (car (car (malebolge-mail-test--calls 'limit))))
                         #'<)
                   '(1 2 3)))
    (should-not (malebolge-mail-test--calls 'process))
    (should-not (malebolge-mail-test--calls 'mark))
    (should-not (malebolge-mail-test--acts))))

(defun malebolge-mail-test--unmark-process (article)
  "Remove ARTICLE's process mark in the summary, as the operator does."
  (with-current-buffer malebolge-mail-test--summary
    (setq gnus-newsgroup-processable
          (delq article gnus-newsgroup-processable))))

(ert-deftest malebolge-mail-open-line-reopening-a-live-summary-restages-nothing ()
  "A second RET on a staged line with a live summary only switches to it."
  :tags '(malebolge-mail-open-line processable)
  (malebolge-mail-test--with-gnus malebolge-mail-test--line-1-specs t
    (malebolge-mail-test--open-line 1)
    (malebolge-mail-test--unmark-process 1)
    (let ((calls (copy-sequence malebolge-mail-test--calls))
          (processable (buffer-local-value 'gnus-newsgroup-processable
                                           malebolge-mail-test--summary)))
      (should (equal processable '(2)))
      (malebolge-mail-test--open-line 1)
      (should (= 1 (length (malebolge-mail-test--calls 'open))))
      (should (equal malebolge-mail-test--calls calls))
      (should (equal (buffer-local-value 'gnus-newsgroup-processable
                                         malebolge-mail-test--summary)
                     processable))
      (should (eq (window-buffer) malebolge-mail-test--summary))
      (should-not (malebolge-mail-test--acts))
      (should (= 1 (length malebolge-mail--staged))))))

(ert-deftest malebolge-mail-open-line-reopening-after-quit-stages-again ()
  "Once the staged summary is gone, RET stages from scratch, one entry."
  :tags '(malebolge-mail-open-line processable)
  (malebolge-mail-test--with-gnus malebolge-mail-test--line-1-specs t
    (malebolge-mail-test--open-line 1)
    (kill-buffer malebolge-mail-test--summary)
    (malebolge-mail-test--open-line 1)
    (should (= 2 (length (malebolge-mail-test--calls 'open))))
    (should (equal (malebolge-mail-test--sorted
                    (buffer-local-value 'gnus-newsgroup-processable
                                        malebolge-mail-test--summary))
                   '(1 2)))
    (should (= 4 (length (malebolge-mail-test--calls 'process))))
    (should (= 1 (length malebolge-mail--staged)))))

(ert-deftest malebolge-mail-open-line-live-summary-of-another-line-stages ()
  "A live summary is reused only for its own plan and line."
  :tags '(malebolge-mail-open-line processable)
  (malebolge-mail-test--with-gnus malebolge-mail-test--line-1-specs t
    (malebolge-mail-test--open-line 1)
    (malebolge-mail-test--open-line 2)
    (should (= 2 (length (malebolge-mail-test--calls 'open))))
    ;; Line 1's live summary, but recorded for another plan.
    (setcar (cdr (assoc malebolge-mail-test--line-1-group malebolge-mail--staged))
            "other-plan")
    (malebolge-mail-test--open-line 1)
    (should (= 3 (length (malebolge-mail-test--calls 'open))))))

(ert-deftest malebolge-mail-open-line-summary-format-holds-no-plan-text ()
  "The eval'd summary-line-format group parameter is built from Gnus's own."
  (malebolge-mail-test--with-gnus malebolge-mail-test--line-1-specs t
    (malebolge-mail-test--open-line 1)
    (let* ((params (nth 1 (car (malebolge-mail-test--calls 'open))))
           (form (cadr (assq 'gnus-summary-line-format params))))
      (should (stringp form))
      (should (string-match-p "%uM" form))
      (should (string-prefix-p (string-remove-suffix "\n" gnus-summary-line-format)
                               form))
      (should-not (string-match-p "example" form)))))

(ert-deftest malebolge-mail--staged-line-format-puts-the-label-last ()
  (should (equal (malebolge-mail--staged-line-format "%U%R %s\n") "%U%R %s %uM\n"))
  (should (equal (malebolge-mail--staged-line-format "%U%R %s") "%U%R %s %uM")))

(defconst malebolge-mail-test--custom-line-format "%U%R%z %-10,10n %s\n"
  "A summary line format unlike Gnus's default.")

(defun malebolge-mail-test--compute-mark-positions (format)
  "Gnus's `gnus-summary-mark-positions' for summary line FORMAT."
  (with-temp-buffer
    (let ((gnus-summary-buffer (current-buffer)))
      (setq-local gnus-summary-line-format-spec
                  (gnus-parse-format format gnus-summary-line-format-alist t))
      (gnus-update-summary-mark-positions)
      gnus-summary-mark-positions)))

(defun malebolge-mail-test--insert-summary-line (format number)
  "Insert the unread summary line of article NUMBER per FORMAT; return the text.
It runs in the current buffer, as the summary buffer."
  (let ((gnus-summary-buffer (current-buffer))
        (gnus-visual nil)
        (gnus-newsgroup-data gnus--dummy-data-list))
    (setq-local gnus-summary-line-format-spec
                (gnus-parse-format format gnus-summary-line-format-alist t))
    (gnus-update-summary-mark-positions)
    (gnus-summary-insert-line
     (make-full-mail-header number "subject" "from <f@x>" "date"
                            (format "<m%d@example.com>" number))
     0 nil nil gnus-unread-mark nil nil "subject")
    (buffer-string)))

(ert-deftest malebolge-mail-staged-line-format-keeps-gnus-mark-positions ()
  "The label sits after the format, so the mark columns do not move."
  :tags '(gnus-summary-mark-positions)
  (dolist (format (list gnus-summary-line-format
                        malebolge-mail-test--custom-line-format))
    (should (equal (malebolge-mail-test--compute-mark-positions
                    (malebolge-mail--staged-line-format format))
                   (malebolge-mail-test--compute-mark-positions format)))))

(ert-deftest malebolge-mail-staged-line-keeps-its-label-and-marks ()
  "On a staged article's line the unread mark is at its computed column."
  :tags '(gnus-summary-mark-positions)
  (dolist (format (list gnus-summary-line-format
                        malebolge-mail-test--custom-line-format))
    (let ((malebolge-mail--staged
           (list (list "nnselect:g" malebolge-mail-test--plan-id
                       (malebolge-mail-test--plan-line
                        (malebolge-mail-test--golden) 1)
                       '(("m1@example.com" 1 "nnimap+fastmail:INBOX" 3001)))))
          (staged-format (malebolge-mail--staged-line-format format)))
      (with-temp-buffer
        (setq-local gnus-newsgroup-name "nnselect:g")
        (let* ((text (malebolge-mail-test--insert-summary-line staged-format 1))
               (label (gnus-user-format-function-M
                       (make-full-mail-header 1 "s" "f" "d" "<m1@example.com>")))
               (unread (alist-get 'unread gnus-summary-mark-positions)))
          (should-not (string-empty-p label))
          (should (string-suffix-p (concat label "\n") text))
          (should (eq (aref text unread) gnus-unread-mark)))))))

(ert-deftest malebolge-mail-open-line-needs-a-running-gnus ()
  "With Gnus not alive it is a user-error, and nothing is installed or opened."
  (malebolge-mail-test--with-gnus malebolge-mail-test--line-1-specs nil
    (should-error (malebolge-mail-test--open-line 1) :type 'user-error)
    (should-not malebolge-mail-test--calls)
    (should-not malebolge-mail--staged)
    (should-not (memq #'malebolge-mail--on-move gnus-summary-article-move-hook))
    (should-not (advice-member-p #'malebolge-mail--on-set-mark
                                 'gnus-request-set-mark))))

(ert-deftest malebolge-mail-open-line-needs-a-line-at-point ()
  (malebolge-mail-test--with-gnus malebolge-mail-test--line-1-specs t
    (let ((buffer (malebolge-mail--show "/nonexistent/plan.json"
                                        (malebolge-mail-test--golden))))
      (unwind-protect
          (with-current-buffer buffer
            (goto-char (point-min))
            (should-error (call-interactively #'malebolge-mail-open-line)
                          :type 'user-error))
        (kill-buffer buffer)))
    (should-not malebolge-mail-test--calls)))

(ert-deftest malebolge-mail-open-line-is-bound-to-ret-in-the-plan-buffer ()
  (should (eq (lookup-key malebolge-mail-plan-mode-map (kbd "RET"))
              #'malebolge-mail-open-line))
  (malebolge-mail-test--with-gnus malebolge-mail-test--line-1-specs t
    (let ((buffer (malebolge-mail--show "/nonexistent/plan.json"
                                        (malebolge-mail-test--golden))))
      (unwind-protect
          (with-current-buffer buffer
            (malebolge-mail--goto-heading 1)
            (should (eq (key-binding (kbd "RET")) #'malebolge-mail-open-line))
            (call-interactively (key-binding (kbd "RET"))))
        (kill-buffer buffer)))
    (should (assoc malebolge-mail-test--line-1-group malebolge-mail--staged))))

(ert-deftest malebolge-mail-open-line-installs-capture-once ()
  (malebolge-mail-test--with-gnus malebolge-mail-test--line-1-specs t
    (malebolge-mail-test--open-line 1)
    (malebolge-mail-test--open-line 1)
    (should (= 1 (cl-count #'malebolge-mail--on-move
                           gnus-summary-article-move-hook)))
    (should (advice-member-p #'malebolge-mail--bind-pushing 'nnselect-push-info))
    (should (advice-member-p #'malebolge-mail--on-set-mark 'gnus-request-set-mark))))

(ert-deftest malebolge-mail-staged-summary-shows-the-staged-action ()
  "`gnus-user-format-function-M' names the staged action of a staged article."
  (malebolge-mail-test--with-gnus malebolge-mail-test--line-1-specs t
    (malebolge-mail-test--open-line 1)
    (with-current-buffer malebolge-mail-test--summary
      (let ((staged (gnus-data-header (gnus-data-find 2)))
            (unstaged (gnus-data-header (gnus-data-find 3))))
        (should (string-match-p "\\`ARCHIVE.*Archive\\'"
                                (gnus-user-format-function-M staged)))
        (should (equal "" (gnus-user-format-function-M unstaged)))))
    ;; Outside a staged group it is empty.
    (with-temp-buffer
      (setq-local gnus-newsgroup-name "nnimap+fastmail:INBOX")
      (should (equal "" (gnus-user-format-function-M
                         (make-full-mail-header 2 "s" "f" "d" "<m1@example.com>")))))))

;;; VT-3: malebolge-mail-move, the move hook, set-mark capture

(defun malebolge-mail-test--in-summary (thunk)
  "Call THUNK in the staged summary buffer."
  (with-current-buffer malebolge-mail-test--summary
    (funcall thunk)))

(ert-deftest malebolge-mail-move-logs-ok-via-malebolge ()
  (malebolge-mail-test--with-gnus malebolge-mail-test--line-1-specs t
    (malebolge-mail-test--open-line 1)
    (malebolge-mail-test--in-summary #'malebolge-mail-move)
    ;; Moved process-marked articles to the target path on the plan's server.
    (should (equal (malebolge-mail-test--calls 'activate)
                   '(("nnimap+fastmail:Archive"))))
    (should (equal (malebolge-mail-test--calls 'move)
                   '((nil "nnimap+fastmail:Archive"))))
    (should (equal (malebolge-mail-test--sorted (malebolge-mail-test--acts))
                   '(("m1@example.com" "move" "INBOX" "Archive" "ok" "malebolge")
                     ("m2@example.com" "move" "deduction/fy15" "Archive" "ok"
                      "malebolge"))))
    (should-not malebolge-mail--via)))

(ert-deftest malebolge-mail-move-logs-failed-for-an-unmoved-article ()
  (malebolge-mail-test--with-gnus malebolge-mail-test--line-1-specs t
    (malebolge-mail-test--open-line 1)
    (setq malebolge-mail-test--movable '(2))
    (malebolge-mail-test--in-summary #'malebolge-mail-move)
    (should (equal (malebolge-mail-test--sorted (malebolge-mail-test--acts))
                   '(("m1@example.com" "move" "INBOX" "Archive" "ok" "malebolge")
                     ("m2@example.com" "move" "deduction/fy15" "Archive" "failed"
                      "malebolge"))))))

(ert-deftest malebolge-mail-move-logs-failed-when-the-move-signals ()
  (malebolge-mail-test--with-gnus malebolge-mail-test--line-1-specs t
    (malebolge-mail-test--open-line 1)
    (cl-letf (((symbol-function 'gnus-summary-move-article)
               (lambda (&rest _) (error "Server went away"))))
      (should-error (malebolge-mail-test--in-summary #'malebolge-mail-move)))
    (should (equal (malebolge-mail-test--sorted
                    (mapcar (lambda (act) (nth 4 act)) (malebolge-mail-test--acts)))
                   '("failed" "failed")))
    (should-not malebolge-mail--via)))

(ert-deftest malebolge-mail-move-refuses-outside-a-move-line ()
  (malebolge-mail-test--with-gnus
      '(("m4@example.org" "nnimap+fastmail:INBOX" 9))
      t
    (malebolge-mail-test--open-line 3)
    (should-error (malebolge-mail-test--in-summary #'malebolge-mail-move)
                  :type 'user-error)
    (should-not (malebolge-mail-test--calls 'move))
    ;; And in a summary that is not staged at all.
    (with-temp-buffer
      (setq-local gnus-newsgroup-name "nnimap+fastmail:INBOX")
      (should-error (malebolge-mail-move) :type 'user-error))
    (should-not (malebolge-mail-test--calls 'move))))

(ert-deftest malebolge-mail-move-refuses-without-process-marks ()
  "Otherwise Gnus would move the current article instead."
  (malebolge-mail-test--with-gnus malebolge-mail-test--line-1-specs t
    (malebolge-mail-test--open-line 1)
    (with-current-buffer malebolge-mail-test--summary
      (setq gnus-newsgroup-processable nil)
      (should-error (malebolge-mail-move) :type 'user-error))
    (should-not (malebolge-mail-test--calls 'move))
    (should-not (malebolge-mail-test--acts))))

(ert-deftest malebolge-mail-move-refuses-when-the-target-group-is-missing ()
  (malebolge-mail-test--with-gnus malebolge-mail-test--line-1-specs t
    (malebolge-mail-test--open-line 1)
    (cl-letf (((symbol-function 'gnus-activate-group) (lambda (&rest _) nil)))
      (let ((err (should-error
                  (malebolge-mail-test--in-summary #'malebolge-mail-move)
                  :type 'user-error)))
        (should (string-match-p "nnimap\\+fastmail:Archive"
                                (error-message-string err)))))
    (should-not (malebolge-mail-test--calls 'move))
    (should-not (malebolge-mail-test--acts))))

(ert-deftest malebolge-mail-move-is-on-b-m-in-staged-summaries-only ()
  (should (eq (lookup-key malebolge-mail-staged-mode-map (kbd "B M"))
              #'malebolge-mail-move))
  (malebolge-mail-test--with-gnus malebolge-mail-test--line-1-specs t
    (malebolge-mail-test--open-line 1)
    (with-current-buffer malebolge-mail-test--summary
      (should (eq (key-binding (kbd "B M")) #'malebolge-mail-move)))))

(ert-deftest malebolge-mail-move-hook-logs-ok-via-gnus-for-a-stock-move ()
  "Outside `malebolge-mail-move', the same hook records via gnus."
  (malebolge-mail-test--with-gnus malebolge-mail-test--line-1-specs t
    (malebolge-mail-test--open-line 1)
    (with-current-buffer malebolge-mail-test--summary
      (run-hook-with-args 'gnus-summary-article-move-hook
                          'move (gnus-data-header (gnus-data-find 2))
                          gnus-newsgroup-name "nnimap+fastmail:Receipts" nil))
    (should (equal (malebolge-mail-test--acts)
                   '(("m1@example.com" "move" "INBOX" "Receipts" "ok" "gnus"))))))

(ert-deftest malebolge-mail-move-hook-ignores-other-groups-and-actions ()
  (malebolge-mail-test--with-gnus malebolge-mail-test--line-1-specs t
    (malebolge-mail-test--open-line 1)
    (let ((header (gnus-data-header
                   (with-current-buffer malebolge-mail-test--summary
                     (gnus-data-find 2)))))
      (run-hook-with-args 'gnus-summary-article-move-hook
                          'move header "nnimap+fastmail:INBOX"
                          "nnimap+fastmail:Archive" nil)
      (dolist (action '(copy crosspost respool))
        (run-hook-with-args 'gnus-summary-article-move-hook
                            action header malebolge-mail-test--line-1-group
                            "nnimap+fastmail:Archive" nil)))
    (should-not (malebolge-mail-test--acts))))

(ert-deftest malebolge-mail--pushing-bound-by-the-push-advice ()
  (let (seen)
    (malebolge-mail--bind-pushing
     (lambda (group) (setq seen (list group malebolge-mail--pushing)))
     "nnselect:g")
    (should (equal seen '("nnselect:g" "nnselect:g")))
    (should-not malebolge-mail--pushing)))

(ert-deftest malebolge-mail--pushing-gates-set-mark-capture-and-maps-all-four ()
  (malebolge-mail-test--with-gnus malebolge-mail-test--line-1-specs t
    (malebolge-mail-test--open-line 1)
    (let ((action '(((3001) add (read)) ((3001) del (read))
                    ((3001) add (tick)) ((3001) del (tick)))))
      ;; Outside a push: nothing.
      (malebolge-mail--on-set-mark "nnimap+fastmail:INBOX" action)
      (should-not (malebolge-mail-test--acts))
      ;; Pushing a group that is not staged: nothing.
      (let ((malebolge-mail--pushing "nnselect:other"))
        (malebolge-mail--on-set-mark "nnimap+fastmail:INBOX" action))
      (should-not (malebolge-mail-test--acts))
      ;; Pushing the staged group: one ok record per mapped delta.
      (let ((malebolge-mail--pushing malebolge-mail-test--line-1-group))
        (malebolge-mail--on-set-mark "nnimap+fastmail:INBOX" action))
      (should (equal (mapcar (lambda (act) (list (nth 1 act) (nth 2 act) (nth 3 act)
                                                 (nth 4 act) (nth 5 act)))
                             (malebolge-mail-test--acts))
                     '(("mark_read" "INBOX" :null "ok" "gnus")
                       ("mark_unread" "INBOX" :null "ok" "gnus")
                       ("flag" "INBOX" :null "ok" "gnus")
                       ("unflag" "INBOX" :null "ok" "gnus")))))))

(ert-deftest malebolge-mail--pushing-capture-matches-group-and-uid-and-skips-set ()
  (malebolge-mail-test--with-gnus malebolge-mail-test--line-1-specs t
    (malebolge-mail-test--open-line 1)
    (let ((malebolge-mail--pushing malebolge-mail-test--line-1-group))
      ;; Wrong group, wrong UID, a `set' delta, unmapped marks: nothing.
      (malebolge-mail--on-set-mark "nnimap+fastmail:Archive" '(((3001) add (read))))
      (malebolge-mail--on-set-mark "nnimap+fastmail:INBOX" '(((3002) add (read))))
      (malebolge-mail--on-set-mark "nnimap+fastmail:INBOX" '(((3001) set (read tick))))
      (malebolge-mail--on-set-mark "nnimap+fastmail:INBOX"
                                   '(((3001) add (dormant)) ((3001) del (expire))))
      (should-not (malebolge-mail-test--acts))
      ;; Another staged entry's group and UID: logged for it alone.
      (malebolge-mail--on-set-mark "nnimap+fastmail:deduction/fy15"
                                   '(((77) add (tick))))
      (should (equal (malebolge-mail-test--acts)
                     '(("m2@example.com" "flag" "deduction/fy15" :null "ok" "gnus"))))
      ;; Inside malebolge-mail-move the via is malebolge.
      (let ((malebolge-mail--via "malebolge"))
        (malebolge-mail--on-set-mark "nnimap+fastmail:INBOX" '(((3001) add (read)))))
      (should (equal (nth 5 (car (last (malebolge-mail-test--acts))))
                     "malebolge")))))

(ert-deftest malebolge-mail--pushing-capture-and-move-hook-never-signal ()
  "An error in either would abort the operator's Gnus move or push."
  (malebolge-mail-test--with-gnus malebolge-mail-test--line-1-specs t
    (malebolge-mail-test--open-line 1)
    (let ((warnings 0))
      (cl-letf (((symbol-function 'display-warning)
                 (lambda (&rest _) (cl-incf warnings))))
        (let ((malebolge-mail--pushing malebolge-mail-test--line-1-group))
          (dolist (garbage '(garbage 42 "text" (1 2 3) ((nil add (read)))
                                    (((a b) add (read)))))
            (malebolge-mail--on-set-mark "nnimap+fastmail:INBOX" garbage))
          (malebolge-mail--on-set-mark nil nil))
        (malebolge-mail--on-move 'move "not-a-header"
                                 malebolge-mail-test--line-1-group
                                 "nnimap+fastmail:Archive" nil)
        (malebolge-mail--on-move 'move nil nil nil nil)
        (malebolge-mail--on-move nil nil nil nil nil))
      ;; The garbage reached the code (it warned) and nothing was logged.
      (should (> warnings 0))
      (should-not (malebolge-mail-test--acts)))))

(provide 'malebolge-mail-ert)
;;; malebolge-mail-ert.el ends here
