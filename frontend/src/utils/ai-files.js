export function getReadyTeacherPdfs(files) {
  return (Array.isArray(files) ? files : []).filter(file =>
    ['ready', 'processing', 'generated', 'saved'].includes(file?.status) &&
    file?.storageVerified !== false &&
    file?.mime_type === 'application/pdf' &&
    String(file?.original_name || '').toLowerCase().endsWith('.pdf')
  );
}

export function countReadyTeacherPdfs(files) {
  return getReadyTeacherPdfs(files).length;
}

export function selectExistingTeacherPdf(files, id) {
  if (id === '' || id == null) return null;
  return getReadyTeacherPdfs(files).find(file => String(file.id) === String(id)) || null;
}

export function clearTeacherPdfSelection(storage, setSourceFile) {
  storage.removeItem('assessly.ai-selected-file-id');
  setSourceFile(null);
}
