/* drop-chips.jsx — the files dragged onto the window that the draft still
   mentions (app/file-drop.js `mentionsIn`): a thumbnail for an image, a
   file / folder icon and the name otherwise. The × takes the mention out of
   the text too. Same look as the attached-image chips (.attach-chip). */

const { Icon: _DC_Icon } = window;

const _DC_ICON = { image: "image", folder: "folder", missing: "warn", tooLarge: "warn" };

function _DC_title(row) {
  const note = row.kind === "missing" ? OMP_TR("file not found") : row.kind === "tooLarge" ? OMP_TR("too large to preview") : "";
  return note ? `${row.path} · ${note}` : row.path;
}

function DropChips({ rows, onRemove }) {
  if (rows.length === 0) return null;
  return (
    <div className="attach-strip">
      {rows.map(row => (
        <div className={`attach-chip${row.thumb ? "" : " drop-file"}${row.kind === "pending" ? " pending" : ""}`} key={row.token} title={_DC_title(row)}>
          {row.thumb
            ? <img className="attach-thumb" src={row.thumb} alt={row.name} />
            : (<>
                <_DC_Icon name={_DC_ICON[row.kind] ?? "file"} size={12} color="var(--fg-3)" />
                <span className="drop-file-name mono">{row.name}</span>
              </>)}
          <button className="attach-remove" title={OMP_TR("remove")} aria-label={OMP_TR("remove")} onClick={() => onRemove(row.token)}>
            <_DC_Icon name="close" size={9} />
          </button>
        </div>
      ))}
    </div>
  );
}

Object.assign(window, { DropChips });
