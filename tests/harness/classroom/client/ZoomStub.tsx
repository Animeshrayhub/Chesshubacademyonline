import React, { forwardRef, useImperativeHandle } from 'react';

/** Zoom cannot run in a harness: this stands in for the video panel and honours the same handle. */
const ZoomStub = forwardRef<any, any>(function ZoomStub(props, ref) {
  useImperativeHandle(ref, () => ({
    toggleMute: async () => true,
    toggleVideo: async () => true,
    isMuted: () => false,
    isVideoOn: () => true,
    changeViewType: async () => {},
    muteAll: async () => true,
  }));
  return (
    <div data-testid="zoom-stub" className={`w-full h-full bg-indigo-950 text-indigo-200 text-[11px] flex items-center justify-center ${props.className || ''}`}>
      VIDEO (Zoom stub)
    </div>
  );
});
export default ZoomStub;
