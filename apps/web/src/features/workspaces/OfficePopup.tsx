import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

export function OfficePopup({
  title,
  wide,
  onClose,
  children,
}: {
  title: string;
  wide?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    closeButton.current?.focus();
    return () => element.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      className={wide ? 'office-popup office-popup-wide' : 'office-popup'}
      aria-labelledby="office-popup-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <header className="office-popup-heading">
        <h2 id="office-popup-title">{title}</h2>
        <button
          ref={closeButton}
          className="icon-button"
          type="button"
          aria-label={`Close ${title}`}
          onClick={onClose}
        >
          <X size={20} aria-hidden="true" />
        </button>
      </header>
      {children}
    </dialog>
  );
}
