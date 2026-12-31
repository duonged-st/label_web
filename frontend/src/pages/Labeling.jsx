import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import Navigation from '../components/Navigation';
import ClassificationLabeling from './ClassificationLabeling';
import SegmentationEditor from '../features/segmentation/editor/SegmentationEditor';
import { useSelectableList } from '../utils/api';
import { useJobScope } from '../utils/useJobScope';
import {
  PROJECT_TASK_TYPES,
  TASK_TYPE_META,
  getDefaultTaskType,
  getProjectTaskTypes
} from '../utils/projectTaskTypes';

export default function Labeling() {
  const [params] = useSearchParams();
  const initialProject = params.get('project') || '';
  const initialImage = params.get('image') || '';
  const rawMode = params.get('mode');
  const validInitialMode = rawMode === 'classification' || rawMode === 'segmentation' ? rawMode : null;
  const startSeg = validInitialMode === 'segmentation';

  const explicitModeRef = useRef(validInitialMode);
  const autoAlignedProjectRef = useRef('');
  const [mode, setMode] = useState(startSeg ? 'segmentation' : 'classification');
  const [projects, selectedProjectId, setSelectedProjectId] = useSelectableList('/projects', undefined, initialProject);
  const [segmentationMounted, setSegmentationMounted] = useState(startSeg);
  const [switching, setSwitching] = useState(false);
  const [focusMode, setFocusMode] = useState(false);
  const segmentation = useRef(null);
  const scope = useJobScope(selectedProjectId);

  const selectedProject = useMemo(
    () => projects.find((project) => project._id === selectedProjectId) || null,
    [projects, selectedProjectId]
  );
  const enabledTaskTypes = useMemo(
    () => (selectedProject ? getProjectTaskTypes(selectedProject) : [...PROJECT_TASK_TYPES]),
    [selectedProject]
  );
  const currentModeDisabled = Boolean(selectedProject && !enabledTaskTypes.includes(mode));

  useEffect(() => {
    if (!selectedProject || !selectedProjectId) return;
    if (autoAlignedProjectRef.current === selectedProjectId) return;
    autoAlignedProjectRef.current = selectedProjectId;

    // Keep explicit direct/job links (?mode=...) open even when the project tag is off.
    if (explicitModeRef.current) return;
    if (!enabledTaskTypes.includes(mode)) {
      const nextMode = getDefaultTaskType(selectedProject);
      if (nextMode === 'segmentation') setSegmentationMounted(true);
      setMode(nextMode);
    }
  }, [selectedProject, selectedProjectId, enabledTaskTypes, mode]);

  const selectMode = async (next) => {
    if (mode === next || switching) return;
    setSwitching(true);
    try {
      if (mode === 'segmentation' && !(await segmentation.current?.prepareLeave())) return;
      explicitModeRef.current = null;
      if (next === 'segmentation') setSegmentationMounted(true);
      setMode(next);
    } finally {
      setSwitching(false);
    }
  };

  const handleSelectProject = useCallback(async (nextId) => {
    if (nextId === selectedProjectId || switching) return;
    const nextProject = projects.find((project) => project._id === nextId) || null;
    const nextEnabled = nextProject ? getProjectTaskTypes(nextProject) : [...PROJECT_TASK_TYPES];
    const mustLeaveSeg = mode === 'segmentation' && !nextEnabled.includes('segmentation');

    if (mustLeaveSeg) {
      setSwitching(true);
      try {
        if (!(await segmentation.current?.prepareLeave())) return;
      } finally {
        setSwitching(false);
      }
    }

    explicitModeRef.current = null;
    autoAlignedProjectRef.current = nextId;
    setSelectedProjectId(nextId);

    if (!nextEnabled.includes(mode)) {
      const nextMode = getDefaultTaskType(nextProject);
      if (nextMode === 'segmentation') setSegmentationMounted(true);
      setMode(nextMode);
    }
  }, [selectedProjectId, switching, projects, mode, setSelectedProjectId]);

  const visibleTabs = PROJECT_TASK_TYPES.filter((type) => enabledTaskTypes.includes(type) || type === mode);
  const tabLabels = {
    classification: 'Gán nhãn theo lớp (Classification)',
    segmentation: 'Gán nhãn theo vùng (Segmentation)'
  };
  const hideSidebar = focusMode && mode === 'segmentation';

  return (
    <div className="flex min-h-screen bg-gray-50">
      {!hideSidebar && <Navigation compact={mode === 'segmentation'} />}
      <div className="flex flex-1 min-w-0 flex-col h-screen overflow-hidden">
        {scope && mode === 'classification' && <p className="truncate bg-blue-50 text-blue-800 px-4 py-2 text-sm">Công việc · {scope.title}</p>}
        <div
          role="tablist"
          aria-label="Chế độ gán nhãn"
          className={`grid ${visibleTabs.length === 1 ? 'grid-cols-1' : 'grid-cols-2'} shrink-0 bg-white border-b border-gray-200 ${mode === 'segmentation' && !hideSidebar ? 'pl-11 lg:pl-0' : ''}`}
        >
          {visibleTabs.map((id) => (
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
              {tabLabels[id]}
            </button>
          ))}
        </div>
        {currentModeDisabled && (
          <div role="status" className="shrink-0 bg-amber-50 dark:bg-amber-950/50 border-b border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200 px-4 py-1.5 text-xs">
            Dự án này hiện không bật thẻ <strong>{TASK_TYPE_META[mode].label}</strong>. Bạn vẫn có thể xem hoặc hoàn tất công việc cũ, hoặc chuyển sang thẻ được bật.
          </div>
        )}
        <div id="panel-classification" role="tabpanel" aria-labelledby="tab-classification" className={`${mode === 'classification' ? 'flex' : 'hidden'} min-h-0 flex-1 flex-col`}>
          <ClassificationLabeling initialImage={initialImage} projects={projects} selectedProjectId={selectedProjectId} setSelectedProjectId={handleSelectProject} active={mode === 'classification'} />
        </div>
        {segmentationMounted && (
          <div id="panel-segmentation" role="tabpanel" aria-labelledby="tab-segmentation" className={`${mode === 'segmentation' ? 'flex' : 'hidden'} min-h-0 flex-1 flex-col`}>
            <SegmentationEditor
              ref={segmentation}
              jobScope={scope}
              initialImage={initialImage}
              projects={projects}
              selectedProjectId={selectedProjectId}
              setSelectedProjectId={handleSelectProject}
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
