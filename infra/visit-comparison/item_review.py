"""Private, receipt-blind sampling. A simultaneous peak is not a basket."""
import math as _imath
import itertools as _it
from collections import Counter as _ItemCounter

_KINDS = ('packaged_item','bottle_or_can','produce')


def _coord(x):
    return type(x) in (float, int) and _imath.isfinite(x) and 0 <= x <= 1


def _eligible(box):
    return (type(box) in (list,tuple) and len(box) == 4 and all(_coord(p) for p in box)
            and box[0] < box[2] and box[1] < box[3])


def item_instants(sequence, shelves, door, contains):
    """Locate a short action for both views without assigning an identity.
    Keep a door sample separate from a display sample. A human box intersecting
    a fixture is a selection cue only. Never use the feet to locate an item.
    """
    options = {}
    for t, f in sequence:
        people = [d for d in f['detections'] if d['class'] == 'person']
        if (len(people) != 1 or f.get('continuityReset') or
                (f.get('motion', {}).get('ratio') or 0) >= .6):
            continue
        p = people[0]
        if (p['evidenceQuality'] != 'usable' or not _coord(p['confidence']) or
                p['confidence'] < .65 or 'ambiguous_track' in p.get('limitations', [])
                or not _eligible(p['box'])):
            continue
        x,y,u,v = p['box']
        touches = sum(any(contains((x+a*(u-x), y+b*(v-y)), z) for z in shelves)
                      for a in (0,.25,.5,.75,1) for b in (.2,.4,.6))
        close = contains(((x+u)/2,v), door)
        carried = False
        for obj in f['detections']:
            if (obj['class'] not in ('cup','bottle') or not _eligible(obj.get('box'))
                    or obj.get('evidenceQuality') != 'usable' or not _coord(obj.get('confidence'))
                    or obj['confidence'] < .65 or 'ambiguous_track' in obj.get('limitations', [])):
                continue
            a,b,c,d = obj['box']
            if x <= (a+c)/2 <= u and y <= (b+d)/2 <= v:
                carried = True
        for tag, score in [('display', touches + 20*carried), ('door', int(close))]:
            if score > 0:
                rank = score, min(.599,f.get('motion',{}).get('ratio') or 0), p['confidence']
                if tag not in options or rank > options[tag][0]:
                    options[tag] = (rank,t)
    return {k:v[1] for k,v in options.items()}


def visible_peak(samples, answers, role, region, contains):
    """Same minimum support as counter-review-selection. Stricter per-kind
    agreement. No receipt, time-only merge, cross-camera addition or SKU.
    samples are three (seconds, digest) pairs from a single view.
    """
    if (role not in ('entrance','checkout') or not region or len(samples) != 3
            or not isinstance(answers,list) or len(answers) != len(samples)):
        return None
    good = []
    for i, ((t, digest), a) in enumerate(zip(samples, answers)):
        if (not isinstance(a,dict) or type(a.get('frame')) is not int or a['frame'] != i+1
                or type(t) not in (int,float) or not _imath.isfinite(t) or t <= 0
                or (i and t <= samples[i-1][0]) or not isinstance(digest,str) or len(digest)!=64):
            return None
        if (a.get('clear') is not True or not _coord(a.get('confidence')) or a['confidence'] < .8
                or not isinstance(a.get('items'),list) or not 1 <= len(a['items']) <= 12):
            continue
        points, kinds = [], []
        for obj in a['items']:
            if not isinstance(obj,dict):
                return None
            x,y,k = obj.get('x'),obj.get('y'),obj.get('kind')
            if (not _coord(x) or not _coord(y) or k not in _KINDS
                    or obj.get('context') != ('in_hand' if role=='entrance' else 'on_counter')
                    or not contains((x,y),region)
                    or any(_imath.hypot(x-p,y-q)<.015 for p,q in points)):
                break
            points.append((x,y))
            kinds.append(k)
        else:
            good.append((t,digest,sorted(kinds)))
    supported = [(len(a[2]),a[2]) for a,b in _it.combinations(good,2)
                 if a[1]!=b[1] and .5 <= b[0]-a[0] <= 5 and a[2]==b[2]]
    if not supported:
        return None
    n,kinds=max(supported)
    return {'peak':n,'categories':dict(_ItemCounter(kinds))}


def side_by_side(entrance, checkout):
    # A checkout view never establishes a doorway crossing. A customer using
    # the app may have no visible goods on the counter.
    return {'in_hand':entrance, 'on_counter':checkout, 'units_at_exit':None,
            'payment':None, 'state':'review_only'}
