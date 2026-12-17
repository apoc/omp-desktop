/* attach-note.jsx — the composer's note about images recent adds did not
   attach (the draft's `attachNote`, OMP_IMAGES.addToNote): one line for the
   images over the limit it was refused under (`note.cap`), one for the ones that could not be read,
   one for dropped files that could not be mentioned (`unmentioned`), each
   followed by the rejected file names (full list in the title). */

const { Icon: _AN_Icon } = window;

function _AN_line(names, text) {
  const shown = names.filter(Boolean).join(", ");
  const full = shown ? `${text}: ${shown}` : text;
  return <div className="attach-note-line" title={full}>{full}</div>;
}

function AttachNote({ note, onDismiss }) {
  const { overCap, unreadable, cap, unmentioned = [] } = note;
  return (
    <div className="attach-note" role="status">
      <div className="attach-note-lines">
        {overCap.length > 0 && _AN_line(overCap, `${
          window.OMP_I18N.plural(overCap.length, "{n} image not attached", "{n} images not attached", { n: overCap.length })
        } · ${OMP_TR("over the {cap}-image limit per message", { cap })}`)}
        {unreadable.length > 0 && _AN_line(unreadable,
          window.OMP_I18N.plural(unreadable.length, "{n} image could not be read", "{n} images could not be read", { n: unreadable.length }))}
        {unmentioned.length > 0 && _AN_line(unmentioned,
          window.OMP_I18N.plural(unmentioned.length, "{n} dropped file could not be mentioned", "{n} dropped files could not be mentioned", { n: unmentioned.length }))}
      </div>
      <button type="button" className="attach-note-dismiss" title={OMP_TR("dismiss")} aria-label={OMP_TR("dismiss")} onClick={onDismiss}>
        <_AN_Icon name="close" size={9} />
      </button>
    </div>
  );
}

Object.assign(window, { AttachNote });
