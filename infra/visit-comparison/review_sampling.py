"""Bounded receipt-blind review selection. A sample is not a product count."""
import math

ZONES=("shelf","cooler","freezer")
MAX_CASES=4
MAX_WINDOWS=8192


def review_cases(candidates, limit=MAX_CASES):
    """Only two-camera indexed windows. One per event, nonoverlapping.
    The caller independently probes media and checks both live camera scopes.
    Times are archive estimates, not a claim of clock synchronization.
    """
    return _choose_cases(candidates,limit,ZONES,"indexed_both")


def _choose_cases(candidates,limit,zones,index_key):
    if type(limit) is not int or not 1<=limit<=MAX_CASES:
        raise ValueError("review_limit")
    if not isinstance(candidates,list) or len(candidates)>MAX_WINDOWS:
        raise ValueError("review_size")
    verified=[]
    for c in candidates:
        if (not isinstance(c,dict) or set(c)!={"event","zone","start","end","support","times",index_key}
                or not isinstance(c["event"],str) or not c["event"]
                or c["zone"] not in zones or type(c[index_key]) is not bool
                or type(c["support"]) is not int or c["support"]<3
                or not isinstance(c["times"],(list,tuple)) or len(c["times"])!=3
                or not all(type(x) in (int,float) and math.isfinite(x) for x in (c["start"],c["end"],*c["times"]))
                or not c["start"]==c["times"][0]<c["times"][1]<c["times"][2]==c["end"]
                or not 1<=c["end"]-c["start"]<=20):
            raise ValueError("review_candidate")
        if c[index_key]:
            verified.append(c)
    ordered=sorted(verified,key=lambda c:(-(c["end"]-c["start"]),-c["support"],-c["end"],c["event"]))
    chosen=[]
    def add(c):
        if len(chosen)>=limit or any(x["event"]==c["event"] or
                not (x["end"]<c["start"] or c["end"]<x["start"]) for x in chosen):
            return False
        chosen.append(c)
        return True
    # Zone diversity is for qualitative calibration, not a statistical sample.
    for zone in zones:
        for c in ordered:
            if c["zone"]==zone and add(c):break
    for c in ordered:
        if len(chosen)>=limit:break
        add(c)
    return chosen


def independent_phase_cases(general, checkout, limit=3):
    """Select independent *observed* windows, never synchronize by timestamp.

    GENERAL input is projected proximity (existing selector); CHECKOUT input
    must be independently detected/verified in the approved checkout zone.
    'indexed_here' is merely a per-camera archive index check, not proof of
    video, item handling, payment, clock calibration or identity. The caller
    revalidates each feed scope and coverage before extraction. No receipt
    quantities or nearest-neighbor pairing enter this bounded qualitative plan.
    """
    if type(limit) is not int or not 1<=limit<=3:
        raise ValueError("phase_review_limit")
    a=_choose_cases(general,limit,ZONES,"indexed_here")
    b=_choose_cases(checkout,limit,("checkout",),"indexed_here")
    return {"state":"review_only","general":a,"checkout":b,
            "association":"unconfirmed","exit_units":None}


def checkout_phase_candidate(clip_id, origin_s, duration_s, report, indexed):
    """Reuse the existing independently decoded overhead counter report.

    clip_id identifies a *video*, not a sale. origin_s is the verified local
    media index origin; no clock correction, cross-camera pairing or new
    decoding here. Three actual observed timestamps must be covered by the
    own-camera index. The shape hints may be accessories; no count is exposed.
    The caller still checks video span/profile/clock before extracting images.
    """
    if (not isinstance(clip_id,str) or not clip_id
            or type(origin_s) not in (int,float) or not math.isfinite(origin_s)
            or type(duration_s) not in (int,float) or not math.isfinite(duration_s)
            or not 0<duration_s<=3600 or not isinstance(report,dict)):
        raise ValueError("checkout_origin")
    peak=report.get("peak")
    if (not isinstance(peak,dict) or not peak or report.get("edge") is not False
            or report.get("review") is not True
            or type(report.get("samples")) is not int or report["samples"]<3
            or type(report.get("distinct")) is not int or report["distinct"]<report["samples"]):
        return None
    return _checkout_window(clip_id,origin_s,duration_s,report,indexed)


def _checkout_window(clip_id,origin_s,duration_s,window,indexed):
    times=tuple(window.get(key) for key in ("start","at","end"))
    if (not all(type(t) in (int,float) and math.isfinite(t) for t in times)
            or not 0<=times[0]<times[1]<times[2]<=duration_s
            or not 1<=times[2]-times[0]<=20):
        return None
    absolute=tuple(origin_s+t for t in times)
    if not all(indexed(t) is True for t in absolute):return None
    return {"event":clip_id,"zone":"checkout","start":absolute[0],"end":absolute[2],
            "support":window["samples"],"times":absolute,"indexed_here":True}


def checkout_board_phase_candidates(clip_id,origin_s,duration_s,report,indexed):
    """Convert the verified optional board probe into the SAME review pool.
    'regions' is never used as an item count or to rank by quantity. Windows
    of one clip cannot become separate sales; selection keeps one per event.
    """
    if (not isinstance(clip_id,str) or not clip_id
            or type(origin_s) not in (int,float) or not math.isfinite(origin_s)
            or type(duration_s) not in (int,float) or not math.isfinite(duration_s)
            or not 0<duration_s<=3600 or not isinstance(report,dict)
            or report.get("state")!="review_only" or report.get("exit_units") is not None
            or report.get("payment") is not None or not isinstance(report.get("windows"),list)
            or len(report["windows"])>12 or type(report.get("distinct")) is not int
            or not 0<=report["distinct"]<=14400):
        raise ValueError("checkout_board_report")
    candidates=[]
    for w in report["windows"]:
        if (not isinstance(w,dict) or w.get("review") is not True
                or type(w.get("regions")) is not int or not 1<=w["regions"]<=8
                or type(w.get("samples")) is not int or not 3<=w["samples"]<=report["distinct"]):
            raise ValueError("checkout_board_window")
        c=_checkout_window(clip_id,origin_s,duration_s,w,indexed)
        if c:candidates.append(c)
    return candidates

def observed_cadence(sequence):
    """Adjacent observation spacing, NOT a media-gap detection."""
    prev=None
    out={}
    for t,_ in sequence:
        if type(t) not in (int,float) or not math.isfinite(t) or (prev is not None and t<=prev):
            raise ValueError("review_clock")
        if prev is not None:
            gap=t-prev
            k=next((name for upper,name in ((.5,"ate_0_5"),(1.25,"ate_1_25"),(2,"ate_2"),
                (3,"ate_3"),(5,"ate_5")) if gap<=upper),"maior_5")
            out[k]=out.get(k,0)+1
        prev=t
    return out


def opaque_review_union(polygons):
    """Only the union of two approved convex zones, never their bounding box.
    Return the same FFmpeg geq mask format used by the existing pair decoder.
    Input polygons must already come from the verified camera profile.
    """
    if not isinstance(polygons,tuple) or len(polygons)!=2:
        raise ValueError("review_mask")
    keeps=[]
    for poly in polygons:
        if (not isinstance(poly,list) or not 3<=len(poly)<=12 or
                any(not isinstance(p,dict) or set(p)!={"x","y"} or
                    any(type(v) not in (int,float) or not math.isfinite(v) or not 0<=v<=1
                        for v in p.values()) for p in poly)):
            raise ValueError("review_polygon")
        points=[(p["x"],p["y"]) for p in poly]
        if len(set(points))!=len(points):
            raise ValueError("review_polygon")
        parts=[]
        for (x,y),(u,v) in zip(points,points[1:]+points[:1]):
            dx,dy=u-x,v-y
            values=[(a-x)*dy-(b-y)*dx for a,b in points]
            # Require a supporting edge against all other vertices; reject
            # zero-area, self-crossing or concave masks, in either winding.
            if max(values)<=1e-9 and min(values)<-1e-9:
                op="lt"
            elif min(values)>=-1e-9 and max(values)>1e-9:
                op="gt"
            else:
                raise ValueError("review_polygon")
            parts.append(f'{op}((X/W-{x:.10f})*({dy:.10f})-(Y/H-{y:.10f})*({dx:.10f}),0)')
        keeps.append("*".join(parts))
    keep=f"max({keeps[0]},{keeps[1]})"
    return "geq="+":".join(f"{plane}='if({keep},{plane}(X,Y),{neutral})'"
                           for plane,neutral in (("lum",16),("cb",128),("cr",128)))


def sample_times(case):
    """Try exact observed anchors first, then two interior archive positions.
    The additional times are extraction candidates, not detector observations.
    """
    a,b=case["start"],case["end"]
    if not 1<=b-a<=20:
        raise ValueError("review_span")
    result=[]
    for t in (*case["times"],a+(b-a)/4,a+3*(b-a)/4):
        if not a<=t<=b or not math.isfinite(t):
            raise ValueError("review_clock")
        if t not in result:
            result.append(t)
    return result


def parse_review_ppm(raw):
    """Single bounded binary RGB frame from the decoder, no comments/metadata."""
    import re
    if not isinstance(raw,bytes):
        raise ValueError("review_ppm")
    header=re.match(rb"\AP6\n([1-9][0-9]{0,3}) ([1-9][0-9]{0,3})\n255\n",raw[:40])
    if not header:
        raise ValueError("review_ppm")
    w,h=map(int,header.groups())
    if not 2<=w<=1280 or not 2<=h<=872 or len(raw)!=header.end()+w*h*3:
        raise ValueError("review_ppm")
    return w,h,memoryview(raw)[header.end():]


def mask_review_rgb(w,h,rgb,polygons):
    """Black initialized output; copy only pixel centers strictly inside the
    verified convex approved polygons. No raw image is written to disk.
    Supports a single approved polygon or the exact union of two.
    """
    if (type(w) is not int or type(h) is not int or not 2<=w<=1280 or not 2<=h<=872
            or len(rgb)!=w*h*3 or type(polygons) is not tuple or not 1<=len(polygons)<=2):
        raise ValueError("review_rgb")
    # Reuse the preceding strict convex/finite/normalized geometry validation.
    opaque_review_union((polygons[0],polygons[-1]))
    out=bytearray(w*h*3)
    for poly in polygons:
        pts=[(p["x"],p["y"]) for p in poly]
        ymin,ymax=min(p[1] for p in pts),max(p[1] for p in pts)
        for j in range(h):
            y=(j+.5)/h
            if not ymin<y<ymax:
                continue
            crossings=[x+(u-x)*(y-v)/(z-v) for (x,v),(u,z) in zip(pts,pts[1:]+pts[:1])
                       if (v<=y<z) or (z<=y<v)]
            if len(crossings)!=2:
                raise ValueError("review_scanline")
            left,right=sorted(crossings)
            lo=max(0,math.floor(left*w-.5+1e-6)+1)
            hi=min(w,math.ceil(right*w-.5-1e-6))
            if hi>lo:
                a=(j*w+lo)*3;b=(j*w+hi)*3
                out[a:b]=rgb[a:b]
    return bytes(out)
