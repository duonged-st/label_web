export default function ImagePagination({ page, totalPages, onPageChange }) {
  if (totalPages <= 1) return null;

  return (
    <div className="flex justify-center items-center gap-4 mt-8">
      <button
        disabled={page === 1}
        onClick={() => onPageChange((p) => p - 1)}
        className="px-4 py-2 border border-gray-300 rounded disabled:opacity-50 hover:bg-gray-50"
      >
        Trang trước
      </button>
      <span className="text-sm font-medium text-gray-700">
        Trang {page} / {totalPages}
      </span>
      <button
        disabled={page === totalPages}
        onClick={() => onPageChange((p) => p + 1)}
        className="px-4 py-2 border border-gray-300 rounded disabled:opacity-50 hover:bg-gray-50"
      >
        Trang sau
      </button>
    </div>
  );
}
