export type ToastTone = 'success' | 'error' | 'info';

export type Notify = (tone: ToastTone, title: string, detail?: string) => void;
