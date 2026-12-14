import { useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import Navigation from '../components/Navigation';
import ClassificationLabeling from './ClassificationLabeling';
import SegmentationEditor from '../features/segmentation/editor/SegmentationEditor';
import { useSelectableList } from '../utils/api';
import { useJobScope } from '../utils/useJobScope';

export default function Labeling() {
  const [params] = useSearchParams();
  const initialProject = params.get('project') || '';
  const initialImage = params.get('image') || '';
  const startSeg = params.get('mode') === 'segmentation';
  const [mode, setMode] = useState(startSeg ? 'segmentation' : 'classification');
  const [projects, selectedProjectId, setSelectedProjectId] = useSelectableList('/projects', undefined, initialProject);
  const [segmentationMounted, setSegmentationMounted] = useState(startSeg);
  const [switching, setSwitching] = useState(false);
  const [focusMode, setFocusMode] = useState(false);
  const segmentation = useRef(null);
  const scope = useJobScope(selectedProjectId);

  const selectMode = async (next) => {
    if (mode === next || switching) return;
    setSwitching(true);
    try {
      if (mode === 'segmentation' && !(await segmentation.current?.prepareLeave())) return;
      if (next === 'segmentation') setSegmentationMounted(true);
      setMode(next);
    } finally {
      setSwitching(false);
    }
  };

  const hideSidebar = focusMode && mode === 'segmentation';

  return (
    <div className="flex min-h-screen bg-gray-50">
      {!hideSidebar && <Navigation compact={mode === 'segmentation'} />}
      <div className="flex flex-1 min-w-0 flex-col h-screen overflow-hidden">
        {scope && mode === 'classification' && <p className="truncate bg-blue-50 text-blue-800 px-4 py-2 text-sm">Công việc · {scope.title}</p>}
        <div role="tablist" aria-label="Chế độ gán nhãn" className={`grid grid-cols-2 shrink-0 bg-white border-b border-gray-200 ${mode === 'segmentation' && !hideSidebar ? 'pl-11 lg:pl-0' : ''}`}>
          {[['classification', 'Gán nhãn theo lớp (Classification)'], ['segmentation', 'Gán nhãn theo vùng (Segmentation)']].map(([id, title]) => (
            <button
              key={id}
              id={`tab-${id}`}
              role="tab"
              aria-selected={mode === id}
              aria-controls={`panel-${id}`}
              disabled={switching}
              onClick={() => selectMode(id)}
              className={`px-4 py-2.5 text-sm font-semibold border-b-2 transition-colors ${
                mode === id ? 'text-blue-600 border-blue-600 bg-blue-50' : 'border-transparent text-gray-600 hover:bg-gray-50'
              }`}
            >
              {title}
            </button>
          ))}
        </div>
        <div id="panel-classification" role="tabpanel" aria-labelledby="tab-classification" className={`${mode === 'classification' ? 'flex' : 'hidden'} min-h-0 flex-1 flex-col`}>
          <ClassificationLabeling initialImage={initialImage} projects={projects} selectedProjectId={selectedProjectId} setSelectedProjectId={setSelectedProjectId} active={mode === 'classification'} />
        </div>
        {segmentationMounted && (
          <div id="panel-segmentation" role="tabpanel" aria-labelledby="tab-segmentation" className={`${mode === 'segmentation' ? 'flex' : 'hidden'} min-h-0 flex-1 flex-col`}>
            <SegmentationEditor
              ref={segmentation}
              jobScope={scope}
              initialImage={initialImage}
              projects={projects}
              selectedProjectId={selectedProjectId}
              setSelectedProjectId={setSelectedProjectId}
              active={mode === 'segmentation'}
              focusMode={focusMode}
              onToggleFocusMode={() => setFocusMode((value) => !value)}
            />
          </div>
        )}
      </div>
    </div>
  );
}
