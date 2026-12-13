import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('caisseDesktop', {
  print: (html: string, printer?: string) => ipcRenderer.invoke('print', html, printer),
  printers: () => ipcRenderer.invoke('printers'),
});
