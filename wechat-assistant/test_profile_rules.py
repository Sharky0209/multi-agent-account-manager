from pathlib import Path
p=Path(r'''D:\Sharky-0.9.35-source\wechat-assistant\test_profile_rules.py''')
s=p.read_text(encoding='utf-8')
s=s.replace('''            "contract": "wechat-todo/v3", "completeness": "complete", "isCurrent": True,\n            "countsComplete": True,''', '''            "contract": "wechat-todo/v3", "completeness": "complete", "isCurrent": True,\n            "actionScope": "row-v1", "countsComplete": True,''')
s=s.replace('''                  "context": [], "messages": [{"kind": "text", "text": "年终盛典活动价格低至299，私信发福利",\n''', '''                  "context": [], "messages": [{"kind": "text", "local_id": 1, "kind": "text", "text": "年终盛典活动价格低至299，私信发福利",\n''')
p.write_text(s,encoding='utf-8')
