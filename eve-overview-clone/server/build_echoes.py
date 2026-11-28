#!/usr/bin/env python3
"""手游（EVE Echoes 国际服 / 星战前夜：无烬星河 国服）静态数据 → 站点用的 JSON。

数据源：开源装配工具 SWEET（MIT，https://github.com/sweet-org/sweet）发布的游戏数据库
  https://sweet.meise.blue/game_data/echoes_db.tbz（解压得 echoes.db，SQLite），版本见 /manup.json 的 echoes_version。
  库里文字有三套：en（英文）、zh（国际服中文）、zhcn（国服用词，如「新纪元」「二型」）。
  只读打开（mode=ro），不执行库里的任何内容。

输出（站点根目录）：
  echoes-data.json  物品、分组、市场分组、属性定义、物品属性、修正（装配计算用）、植入体、纳米核心、
                    无人机 NPC 装备（npc）；装配计算引擎 js/echoes-engine.js 读这个文件
  echoes-nano.json  纳米核心词条（分类 82 / 83 的物品、它们的修正、词条分级表），装配里用到纳米核心时才加载
  echoes-desc.json  物品描述（资料库详情页按需加载）

用法：python3 build_echoes.py echoes.db --out <站点目录> [--version 218811]
"""
import argparse
import json
import os
import re
import sqlite3
import sys

LANGS = ('en', 'zh', 'zhcn')
# 物品 ID 的前两位是分类：10 舰船 11 装备 12 子系统 13 弹药 14 无人机 15 舰载机 16 植入体 49 技能
# 81 纳米核心（薄膜） 82 纳米核心词条 83 金核专用词条 93 角色（装配计算的「飞行员」）
ALWAYS_CATS = {49, 82, 83, 93}
FIT_CATS = {10, 11, 12, 13, 14, 15, 16, 49, 81, 82, 83, 93}


def jl(s, default=None):
    """库里的列表 / 字典列是 JSON 文本（偶尔是 'None' 或空串）"""
    if s is None or s == '' or s == 'None':
        return default
    try:
        return json.loads(s)
    except ValueError:
        return default


def num(v):
    """整数存成整数，省体积"""
    if isinstance(v, float) and v.is_integer() and abs(v) < 2 ** 53:
        return int(v)
    return v


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('db')
    ap.add_argument('--out', default='.')
    ap.add_argument('--version', type=int, default=0, help='echoes_version（manup.json），写进数据方便核对')
    args = ap.parse_args()

    con = sqlite3.connect(f'file:{args.db}?mode=ro', uri=True)
    con.row_factory = sqlite3.Row
    q = lambda sql, *a: con.execute(sql, a).fetchall()

    strings = {r['id']: r for r in q('SELECT id, source, en, zh, zhcn FROM localised_strings')}

    def tr(key, fallback=''):
        """按 key 取三种语言；缺的语言依次退回 en / source / 原名"""
        r = strings.get(key) if key else None
        if r is None:
            return [fallback] * 3 if fallback else None
        base = r['en'] or r['source'] or fallback
        out = []
        for lang in LANGS:
            v = r[lang] or (r['zh'] if lang == 'zhcn' else None) or base
            out.append((v or '').strip())
        return out

    def item_name(row):
        # nameKey = -2：名字由 sourceName 里的 {ID} 片段拼出来（如「{610967} {36133}」= 小型 + 来复磁轨炮）
        if row['nameKey'] == -2:
            ids = [int(x) if x.isdigit() else 0 for x in re.findall(r'{([^}]*)}', row['sourceName'] or '')]
            parts = [tr(i) or ['[?]'] * 3 for i in ids]
            return [' '.join(p[k] for p in parts) if k == 0 else ''.join(p[k] for p in parts) for k in range(3)]
        return tr(row['nameKey'], row['sourceName'] or '') or [row['sourceName'] or ''] * 3

    # ---- 装配计算还要用、但没上市场的物品（js/echoes-engine.js 用） ----
    #   无人机 / 舰载机实际开火的 NPC 装备（属性 48 entityEquipmentID → npc_equipment 表的高/中/低槽物品）
    #   舰船模式（ship_modes 的 modeId）、植入体分支 / 升级槽可选的单元（implantFramework 里列出的物品）
    market = {r['id'] for r in q('SELECT id FROM items WHERE marketGroupId > 0')}
    extra_ids = set()
    eq_ids = set()
    for r in q('SELECT itemId, value FROM item_attributes WHERE attributeId = 48'):
        if r['itemId'] in market and r['itemId'] // 1_000_000_000 in (14, 15) and r['value']:
            eq_ids.add(int(r['value']))
    npc_equip = {}
    for r in q('SELECT * FROM npc_equipment'):
        if r['id'] in eq_ids:
            slots = [jl(r[k], []) or [] for k in ('highslot', 'medslot', 'lowslot')]
            npc_equip[r['id']] = slots
            for s in slots:
                extra_ids.update(s)
    for r in q('SELECT shipId, modeId FROM ship_modes'):
        if r['shipId'] in market:
            extra_ids.add(r['modeId'])
    for r in q('SELECT id, implantFramework FROM implants'):
        if r['id'] not in market:
            continue
        for v in (jl(r['implantFramework'], {}) or {}).values():
            if v and v[0] not in (2, 5):   # 2 通用槽 / 5 副植入体通用槽不限物品，其余列出可选物品
                extra_ids.update(v[1:])
    extra_ids -= market

    # ---- 物品：上了市场分组的（玩家能接触到的）+ 技能 / 纳米词条 / 角色 + 上面的装配额外物品 ----
    items = {}
    desc = {}
    for r in q('SELECT * FROM items'):
        iid = r['id']
        cat = iid // 1_000_000_000
        extra = iid in extra_ids
        if not (r['marketGroupId'] > 0 or cat in ALWAYS_CATS or extra):
            continue
        it = {'n': item_name(r)}
        if r['marketGroupId'] > 0:
            it['mg'] = r['marketGroupId']
        for col, key in (('mainCalCode', 'main'), ('onlineCalCode', 'onl'), ('activeCalCode', 'act')):
            if r[col]:
                it[key] = r[col]
        bc = jl(r['shipBonusCodeList'], [])
        if bc:
            it['bc'] = bc
            it['bs'] = jl(r['shipBonusSkillList'], [])
        pre = jl(r['preSkill'], [])
        if pre:
            it['pre'] = pre
        if r['exp']:
            it['exp'] = num(r['exp'])
        if r['product']:
            it['prod'] = r['product']
        ds = jl(r['descSpecial'], [])
        if ds:
            it['ds'] = ds
        if r['sizeLicense'] not in (None, '', 'None'):
            it['lic'] = jl(r['sizeLicense'], r['sizeLicense'])
        if r['published']:
            it['pub'] = 1
        items[iid] = it
        if extra:
            continue   # 额外物品不进资料库描述
        d = tr(r['descKey'])
        if d and any(d):
            # 国服描述多数与国际服中文相同，相同时只存 [en, zh]（页面取不到 zhcn 时用 zh）
            desc[iid] = d[:2] if d[2] == d[1] else d

    # 舰船加成、技能等级用到的修正代码；物品自身的代码
    codes = set()
    for iid, it in items.items():
        for k in ('main', 'onl', 'act'):
            c = it.get(k)
            if not c:
                continue
            if '%d' in c:   # 技能：/Skill/…/Lv%d/，1–5 级各一条
                codes.update(c.replace('%d', str(lv)) for lv in range(0, 6))
            else:
                codes.add(c)
                # 植入体等用到的被动代码（SWEET getPassiveCalCode：最后一段数字前插「被动」）
                codes.add(re.sub(r'/\d+/$', lambda m: '/被动' + m.group(0), c))
        codes.update(it.get('bc', []))
    # 植入体全局护盾 / 装甲加成（SWEET implantShieldArmorModifiers，按 typeCode 取，code 与 typeCode 相同）
    codes.add('/implant/global/shieldarmor')

    # ---- 修正：code → [[changeType, changeRange, attributeId, value, attributeOnly, rangeNameKey]] ----
    mods = {}
    range_names = set()
    for r in q('SELECT * FROM item_modifiers'):
        if r['code'] not in codes:
            continue
        mods.setdefault(r['code'], []).append([
            r['changeType'], r['changeRange'], r['attributeId'], num(r['attributeValue']),
            1 if r['attributeOnly'] else 0, r['changeRangeModuleNameId'] or 0])
        if r['changeRangeModuleNameId']:
            range_names.add(r['changeRangeModuleNameId'])

    # ---- 物品属性 ----
    for r in q('SELECT itemId, attributeId, value FROM item_attributes'):
        it = items.get(r['itemId'])
        if it is not None:
            it.setdefault('a', {})[r['attributeId']] = num(r['value'])
    # 效果（是否激活型、默认效果）
    for r in q('SELECT itemId, effectId, isDefault FROM item_effects'):
        it = items.get(r['itemId'])
        if it is not None:
            it.setdefault('e', []).append(r['effectId'] if not r['isDefault'] else -r['effectId'])

    # ---- 属性定义 ----
    attrs = {}
    for r in q('SELECT * FROM attributes'):
        attrs[r['id']] = {
            'k': r['attributeName'],
            'c': r['attributeCategory'],
            'op': jl(r['attributeOperator'], []),
            'to': jl(r['toAttrId'], []),
            'st': 1 if r['stackable'] else 0,
            'hi': 1 if r['highIsGood'] else 0,
            'dv': num(r['defaultValue']),
            'u': r['unitId'],
            'n': tr(r['nameLocalisationKey']) if r['nameLocalisationKey'] else None,
            'un': tr(r['unitLocalisationKey'], r['attributeSourceUnit'] or '') if (r['unitLocalisationKey'] or r['attributeSourceUnit']) else None,
            'f': r['attributeFormula'] or '',
            'max': r['maxAttributeId'] or 0,
            'chg': r['chargeRechargeTimeId'] or 0,
            'av': 1 if r['available'] else 0,
        }
        attrs[r['id']] = {k: v for k, v in attrs[r['id']].items() if v not in (None, '', [], 0) or k in ('st', 'hi')}

    # ---- 分组 / 分类 / 市场分组 / 单位 ----
    groups = {r['id']: tr(r['localisedNameIndex'], r['sourceName'] or '') for r in q('SELECT id, localisedNameIndex, sourceName FROM groups')}
    cats = {r['id']: tr(r['localisedNameIndex'], r['sourceName'] or '') for r in q('SELECT id, localisedNameIndex, sourceName FROM categories')}
    mgs = {}
    for r in q('SELECT * FROM market_group'):
        mgs[r['id']] = {'p': r['parentId'] or 0, 'n': tr(r['localisationIndex'], (r['sourceName'] or '').replace('-复数', '')), 'i': r['iconIndex'] or 0}
    units = {r['id']: [r['displayName'] or '', r['unitName'] or ''] for r in q('SELECT * FROM unit')}
    effects = {r['id']: {'k': r['effectName'], 'c': r['effectCategory'], 'dur': r['durationAttributeId'], 'dis': r['dischargeAttributeId'],
                         'rng': r['rangeAttributeId'], 'fal': r['falloffAttributeId'], 'trk': r['trackingSpeedAttributeId'],
                         'off': r['isOffensive'], 'as': r['isAssistance']} for r in q('SELECT * FROM effects')}
    level_attr = {r['attrId']: r['formula'] for r in q('SELECT * FROM level_attribute')}
    bonus_text = {r['id']: tr(r['localisedTextId']) for r in q('SELECT * FROM item_bonus_text')}

    # ---- 植入体、纳米核心 ----
    implants = {r['id']: {'o': r['originalTypeId'], 'r': r['rarity'], 't': r['implantType'], 'fw': jl(r['implantFramework'], {})}
                for r in q('SELECT * FROM implants') if r['id'] in items and r['id'] not in extra_ids}
    nanocores = {}
    for r in q('SELECT * FROM item_nanocores'):
        if r['itemId'] not in items:
            continue
        nanocores[r['itemId']] = {'fg': r['filmGroup'], 'q': r['filmQuality'], 'gold': r['isGold'], 'other': r['otherItemId'],
                                  'ships': jl(r['availableShips'], []), 'sel': jl(r['selectableModifierItems'], []),
                                  'trained': jl(r['trainableModifierItems'], [])} if 'selectableModifierItems' in r.keys() else dict(r)
    affix = {r['attrId']: dict(r) for r in q('SELECT * FROM item_nanocore_affix')}
    gold_class = [dict(r) for r in q('SELECT * FROM gold_nano_attr_class')]
    ship_nano = {}
    for r in q('SELECT shipId, nanocoreId FROM ship_nanocore'):
        ship_nano.setdefault(r['shipId'], []).append(r['nanocoreId'])
    ship_modes = {}
    for r in q('SELECT shipId, modeId FROM ship_modes'):
        ship_modes.setdefault(r['shipId'], []).append(r['modeId'])

    # 纳米核心词条单独一个文件（约占一半体积）
    NANO_CATS = {82, 83}
    nano_items = {i: it for i, it in items.items() if i // 1_000_000_000 in NANO_CATS}
    nano_codes = set()
    for it in nano_items.values():
        for k in ('main', 'onl', 'act'):
            c = it.get(k)
            if c:
                nano_codes.add(c)
                nano_codes.add(re.sub(r'/\d+/$', lambda m: '/被动' + m.group(0), c))
    core_codes = set()
    for i, it in items.items():
        if i in nano_items:
            continue
        for k in ('main', 'onl', 'act'):
            c = it.get(k)
            if c:
                core_codes.update(c.replace('%d', str(lv)) for lv in range(0, 6)) if '%d' in c else core_codes.update(
                    (c, re.sub(r'/\d+/$', lambda m: '/被动' + m.group(0), c)))
        core_codes.update(it.get('bc', []))
    nano_mods = {c: rows for c, rows in mods.items() if c in nano_codes and c not in core_codes}
    for i in nano_items:
        del items[i]
    for c in nano_mods:
        del mods[c]
    nano_data = {'it': nano_items, 'mod': nano_mods, 'nano': nanocores, 'affix': affix, 'gold': gold_class, 'shipNano': ship_nano}

    data = {
        'v': {'echoes': args.version, 'items': len(items)},
        'langs': list(LANGS),
        'cat': cats, 'grp': groups, 'mg': mgs, 'unit': units,
        'attr': attrs, 'eff': effects, 'lvl': level_attr, 'bt': bonus_text,
        'rn': {k: tr(k) for k in sorted(range_names)},
        'it': items, 'mod': mods,
        'imp': implants, 'modes': ship_modes,
        # 无人机 / 舰载机的 NPC 装备：entityEquipmentID → [高槽物品, 中槽物品, 低槽物品]
        'npc': npc_equip,
    }
    os.makedirs(args.out, exist_ok=True)
    for name, obj in (('echoes-data.json', data), ('echoes-nano.json', nano_data), ('echoes-desc.json', desc)):
        path = os.path.join(args.out, name)
        tmp = path + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(obj, f, ensure_ascii=False, separators=(',', ':'))
        os.replace(tmp, path)
        print(name, os.path.getsize(path), file=sys.stderr)


if __name__ == '__main__':
    main()
