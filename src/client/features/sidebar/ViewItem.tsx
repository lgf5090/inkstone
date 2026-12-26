import type { ViewKind } from '@shared/types';
import { cn } from '../../lib/cn';
import { useDropState } from '../../lib/drop-state';
import { useNotes } from '../../store/notes';
import { isNoteDrag, leftDropTarget, readDraggedNoteIds } from '../../lib/note-drag';
import { useSidebarDensity } from './sidebar-density';

export function ViewItem({ icon, label, view, count, active, onSelect, }: {
    icon: React.ReactNode;
    label: string;
    view: ViewKind;
    count?: number;
    active: boolean;
    onSelect: (view: ViewKind) => void;
}) {
    const touch = useSidebarDensity() === 'touch';
    const [dropping, setDropping] = useDropState(false);
    const patchNote = useNotes((s) => s.patchNote);
    const acceptsDrop = view === 'starred' || view === 'archived' || view === 'trash';
    const deleteNote = useNotes((s) => s.deleteNote);
    return (<button type="button" aria-current={active ? 'page' : undefined} onClick={() => onSelect(view)} onDragOver={(e) => {
            if (!acceptsDrop || !isNoteDrag(e))
                return;
            e.preventDefault();
            setDropping(true);
        }} onDragLeave={(e) => {
            if (leftDropTarget(e))
                setDropping(false);
        }} onDrop={(e) => {
            setDropping(false);
            const ids = readDraggedNoteIds(e);
            if (ids.length === 0)
                return;
            e.preventDefault();
            void (async () => {
                for (const id of ids) {
                    if (view === 'starred')
                        await patchNote(id, { isStarred: true });
                    else if (view === 'archived')
                        await patchNote(id, { isArchived: true });
                    else if (view === 'trash')
                        await deleteNote(id);
                }
            })();
        }} className={cn('group relative flex w-full items-center gap-2.5 rounded-[var(--r-md)] px-2 text-left', touch ? 'h-11' : 'h-10 md:h-[30px]', 'transition-colors duration-[var(--dur-fast)]', active
            ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]', dropping && 'ring-1 ring-[var(--accent)]')}>
      <span className={cn('shrink-0', active ? 'text-[var(--accent)]' : 'text-[var(--text-tertiary)]')}>
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate text-[length:var(--text-12-5)] font-medium">{label}</span>
      {count != null && count > 0 && (<span className="shrink-0 text-[length:var(--text-11)] tabular text-[var(--text-quaternary)]">{count}</span>)}
    </button>);
}
