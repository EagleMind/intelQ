import React, { useCallback, useMemo, useState } from 'react';
import { RefreshCw, Search, Tag } from 'lucide-react';
import { api } from '../services/api';
import { useDb } from '../store/DbContext';
import { useAnnotations } from '../store/AnnotationContext';
import AnnotationBadge from './annotations/AnnotationBadge';
import type { TableDataResponse } from '../types/api';
import '../index.css';

interface TableSnapshot {
  tableName: string;
  columns: string[];
  rows: (string | null)[][];
  totalRows: number;
  limit: number;
  offset: number;
}

const cellText = (v: string | null) => (v === null ? 'NULL' : v);

const DataExplorer: React.FC = () => {
  const { status, tables, refreshSchema, setStatusMessage, setLoading } = useDb();
  const { openPanel } = useAnnotations();
  const dbConnected = status.connected;

  const [showTableModal, setShowTableModal] = useState(false);
  const [modalData, setModalData] = useState<TableSnapshot | null>(null);
  const [pageSize, setPageSize] = useState(50);
  const [searchTerm, setSearchTerm] = useState('');
  const [tableFilter, setTableFilter] = useState('');

  const loadTableData = useCallback(
    async (tableName: string, limit = pageSize, offset = 0) => {
      try {
        setLoading(true);
        setStatusMessage(`Loading ${tableName}...`);
        const resp: TableDataResponse = await api.getTableData(tableName, limit, offset);
        setModalData({
          tableName,
          columns: resp.columns.map(c => c.name),
          rows: resp.rows,
          totalRows: resp.total_rows,
          limit: resp.limit,
          offset: resp.offset,
        });
        setShowTableModal(true);
        setStatusMessage(`Loaded ${resp.rows.length} rows from ${tableName}`);
      } catch (e) {
        setStatusMessage(`Failed to load: ${e}`);
      } finally {
        setLoading(false);
      }
    },
    [pageSize, setLoading, setStatusMessage]
  );

  const handlePagination = useCallback(
    (direction: 'next' | 'prev') => {
      if (!modalData) return;
      const newOffset =
        direction === 'next'
          ? modalData.offset + modalData.limit
          : Math.max(0, modalData.offset - modalData.limit);
      loadTableData(modalData.tableName, modalData.limit, newOffset);
    },
    [modalData, loadTableData]
  );

  const handlePageSizeChange = useCallback(
    (n: number) => {
      setPageSize(n);
      if (modalData) loadTableData(modalData.tableName, n, 0);
    },
    [modalData, loadTableData]
  );

  const filteredRows = useMemo(() => {
    if (!modalData) return [] as (string | null)[][];
    if (!searchTerm) return modalData.rows;
    const needle = searchTerm.toLowerCase();
    return modalData.rows.filter(row =>
      row.some(cell => cell !== null && cell.toLowerCase().includes(needle))
    );
  }, [modalData, searchTerm]);

  const visibleTables = useMemo(() => {
    const needle = tableFilter.trim().toLowerCase();
    return needle ? tables.filter(t => t.toLowerCase().includes(needle)) : tables;
  }, [tables, tableFilter]);

  const exportTableData = () => {
    if (!modalData) return;
    const escape = (v: string) =>
      /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
    const csv = [
      modalData.columns.map(escape).join(','),
      ...modalData.rows.map(row => row.map(c => escape(cellText(c))).join(',')),
    ].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${modalData.tableName}_data.csv`;
    a.click();
    URL.revokeObjectURL(url);
    setStatusMessage(`Exported ${modalData.tableName}`);
  };

  return (
    <div className="h-full flex flex-col bg-card">
      <div className="pl-4 pr-2 pt-3 pb-2 flex items-center gap-1">
        <h2 className="m-0 text-foreground text-sm font-semibold flex-1">
          Tables{' '}
          {tables.length > 0 && <span className="font-normal text-muted-foreground">{tables.length}</span>}
        </h2>
        <button
          className="btn btn-ghost btn-icon"
          onClick={() => openPanel()}
          disabled={!dbConnected}
          title="Describe tables and columns"
          aria-label="Describe tables and columns"
        >
          <Tag className="w-4 h-4" />
        </button>
        <button
          className="btn btn-ghost btn-icon"
          onClick={refreshSchema}
          disabled={!dbConnected}
          title="Reload tables and columns"
          aria-label="Reload tables and columns"
        >
          <RefreshCw className="w-4 h-4" />
        </button>
      </div>

      {tables.length > 8 && (
        <div className="relative px-3 pb-2">
          <Search className="w-3.5 h-3.5 absolute left-5.5 top-2 text-muted-foreground pointer-events-none" />
          <input
            className="w-full bg-surface-inset border border-border rounded-md pl-8 pr-2 py-1 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-primary"
            placeholder="Find a table"
            aria-label="Find a table"
            value={tableFilter}
            onChange={e => setTableFilter(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Escape') setTableFilter('');
            }}
          />
        </div>
      )}

      <div className="flex-1 px-2 pb-2 overflow-y-auto min-h-0">
        {!dbConnected ? (
          <p className="px-2 text-sm text-muted-foreground">Connect to a database to see its tables.</p>
        ) : tables.length === 0 ? (
          <p className="px-2 text-sm text-muted-foreground">This database has no tables.</p>
        ) : visibleTables.length === 0 ? (
          <p className="px-2 text-sm text-muted-foreground">No table matches “{tableFilter}”.</p>
        ) : (
          <ul className="list-none m-0 p-0">
            {visibleTables.map(table => (
              <li key={table} className="group flex items-center rounded-md hover:bg-accent focus-within:bg-accent">
                <button
                  className="flex-1 min-w-0 px-2 py-1.5 text-sm text-foreground text-left flex items-center gap-2 cursor-pointer"
                  onClick={() => loadTableData(table)}
                  title={`Browse ${table}`}
                >
                  <span className="truncate">{table}</span>
                  <AnnotationBadge tableName={table} />
                </button>
                <button
                  className="p-1.5 mr-0.5 text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100 cursor-pointer"
                  onClick={() => openPanel(table)}
                  title={`Describe ${table}`}
                  aria-label={`Describe ${table}`}
                >
                  <Tag className="w-3.5 h-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {showTableModal && modalData && (
        <div className="modal-overlay" onClick={() => setShowTableModal(false)}>
          <div
            className="modal table-data-modal"
            onClick={e => e.stopPropagation()}
          >
            <div className="modal-header">
              <h3>Table: {modalData.tableName}</h3>
              <button className="modal-close" onClick={() => setShowTableModal(false)}>
                ×
              </button>
            </div>

            <div className="modal-body">
              <div className="table-controls">
                <div className="search-container">
                  <input
                    type="text"
                    className="search-input"
                    placeholder="Search current page..."
                    value={searchTerm}
                    onChange={e => setSearchTerm(e.target.value)}
                  />
                </div>
                <div className="page-size-container">
                  <label className="page-size-label">Rows per page:</label>
                  <select
                    className="page-size-select"
                    value={pageSize}
                    onChange={e => handlePageSizeChange(Number(e.target.value))}
                  >
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                    <option value={100}>100</option>
                    <option value={200}>200</option>
                  </select>
                </div>
              </div>

              <div className="table-info">
                <span className="info-badge">
                  {modalData.totalRows.toLocaleString()} total
                </span>
                {searchTerm && (
                  <span className="info-badge">{filteredRows.length} filtered</span>
                )}
                <span className="info-badge">
                  {modalData.offset + 1}-
                  {Math.min(modalData.offset + pageSize, modalData.totalRows)}
                </span>
              </div>

              <div className="data-table-container overflow-auto max-h-[55vh]">
                <table className="data-table">
                  <thead>
                    <tr>
                      {modalData.columns.map(col => (
                        <th key={col}>{col}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {filteredRows.map((row, idx) => (
                      <tr key={idx}>
                        {row.map((cell, cellIdx) => (
                          <td key={cellIdx} title={cellText(cell)}>
                            {cellText(cell)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="modal-footer">
              <div className="pagination">
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => handlePagination('prev')}
                  disabled={modalData.offset === 0}
                >
                  Previous
                </button>
                <span className="pagination-info">
                  {modalData.offset + 1}-
                  {Math.min(modalData.offset + modalData.limit, modalData.totalRows)} of{' '}
                  {modalData.totalRows}
                </span>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => handlePagination('next')}
                  disabled={
                    modalData.offset + modalData.limit >= modalData.totalRows
                  }
                >
                  Next
                </button>
              </div>
              <div className="modal-actions">
                <button className="btn btn-secondary" onClick={exportTableData}>
                  Export CSV
                </button>
                <button
                  className="btn btn-secondary"
                  onClick={() => setShowTableModal(false)}
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default DataExplorer;
