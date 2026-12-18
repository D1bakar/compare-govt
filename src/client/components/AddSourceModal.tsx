import { SourceConfigModal } from './SourceConfigModal';

interface AddSourceModalProps {
  onClose: () => void;
  onCreated: (id: string, name: string) => void;
}

export function AddSourceModal({ onClose, onCreated }: AddSourceModalProps) {
  return <SourceConfigModal mode="create" onClose={onClose} onSaved={onCreated} />;
}
