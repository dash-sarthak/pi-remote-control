# Sourced before each command you run from the chat: there is no terminal to
# edit in, so an editor would wait on input forever. Tools that open one
# (git commit, crontab -e) get `false` and fail at once; editors typed by
# name are refused with the reason.
export EDITOR=false VISUAL=false GIT_EDITOR=false GIT_SEQUENCE_EDITOR=false
for pichat_editor in vi vim nvim view vimdiff nano pico emacs micro ed joe mcedit hx kak; do
  eval "${pichat_editor}() { echo \"${pichat_editor} can't open here: commands from the chat have no terminal\" >&2; return 1; }"
done
unset pichat_editor
