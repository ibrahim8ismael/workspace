# المكاتب والاجتماعات في Gather V1

## المكتب والملكية

المكتب بيتكوّن من منطقة خاصة قابلة للتخصيص، ورسومات أثاث، وتصادم، وحالة ربط بالمستخدم. الـ **66 desk nooks** في 50 Hello World كل واحد فيهم 9 بلاطات. وجود كرسي أو كمبيوتر لوحده ما بيحددش مكتب قابل للحجز. [تحليل الراستر ومجموعات المكاتب](../50-helloworld/analysis.md) · [Add or Remove Desks](https://support.gather.town/articles/3735354184-add-or-remove-desks-in-your-office)

| الحالة | سلوك Gather الموثّق |
| --- | --- |
| مكتب فاضي | الـ hover يطلع Claim للمستخدم المؤهّل. ممكن المستخدم يستلم مكتب متعيّن له من دعوة، ويظهر له Walk to desk |
| مكتبك | الـ hover يطلع Customize أو Unclaim. التخصيص فيه فرش، مكتب، كرسي وكمبيوتر. تقدر تمسح عنصر من نفس واجهة الأدوات |
| مكتب شخص تاني | الـ hover ممكن يطلع Wave أو رسالة. نقطة الحالة جنب الاسم تعبّر عن Available أو Busy أو Do Not Disturb |
| تغيير المكتب | فكّ الربط من المكتب الحالي، ثم Claim للمكتب الجديد. التخصيص مش بينتقل تلقائيًا |
| إزالة عضو | Gather بيفك ربط المكتب ويستبقي المكتب والتخصيصات لحد ما تتشال بأدوات التعديل |

[Claim and Customize Your Desk](https://support.gather.town/articles/3227467030-claim-and-customize-your-desk) · [Start Conversations](https://support.gather.town/articles/4772337318-start-conversations-wave-ring-and-walk-over)

### Clean Desk

في Gather Classic اتأكدنا من **التخصيص والمسح** ومن إن إزالة عضو أو تغيير مكتب ممكن تسيب عناصر التخصيص مرتبطة بالمكان. ما اتأكدناش من زر Gather أصلي باسم Clean Desk يمسح المكتب دفعة واحدة. [Claim and Customize Your Desk](https://support.gather.town/articles/3227467030-claim-and-customize-your-desk) · [Add or Remove Desks](https://support.gather.town/articles/3735354184-add-or-remove-desks-in-your-office)

زر **Clean Desk** اللي شوفناه في Open Office موجود في كود مشروعنا على `origin/master` عند `7e4bfb4`. الواجهة تبعت `action: clean` مع `expectedVersion`. السيرفر يطلب إن المستخدم يكون صاحب المكتب وموجود داخل الغرفة، وبعدها يمسح العناصر المؤقتة ويزيد الإصدار لما القائمة تتغير. الملكية والأثاث الأساسي ليهم بياناتهم المستقلة. مسارات التنفيذ في المشروع هي `apps/web/src/features/office/RoomAccessControls.tsx` و`apps/api/src/modules/office/runtime/room-access.ts`.

## الكلام القريب والـ Private Areas

- في المساحة العادية، الاتصال يبدأ على بعد **5 بلاطات** ويكون كامل عند **بلاطتين** وفق توثيق Gather. لما المسافة تزيد، الاتصال بيضعف وبينتهي.
- في Private Area، المشاركين في نفس المنطقة بيتوصلوا حتى لو بعيدين جوّه نفس حدودها. اللي برّه ما بيدخلش في نفس الاتصال لمجرد إنه واقف جنب الباب.
- Quiet Mode يضيّق الاتصال لبلاطة واحدة. Ghost وDo Not Disturb لهم استثناءات في وصول الصوت والفيديو. الـ Bubble محادثة فرعية منفصلة وسلوكها مش نفس قواعد Private Area.
- دخول المنطقة يبرز المنطقة ويغمّق بقية الماب. الـ Participants Panel بيعرض اسمها والأشخاص المتصلين في نفس المنطقة.
- في Remote Office، دور العضو أو الأدمن أو الـ Mapmaker يسمح بقفل منطقة الاجتماع حسب الإعداد. محاولة الدخول تتوقف، والناس جوّه يقدروا يقبلوا أو يرفضوا. القفل والـ A/V قواعد منفصلة عن صورة الباب.
- في 50 Hello World، طلب الضيف دخول منطقة مكتب مقفولة ظهر عند العضو بخياري `Deny entry` و`Admit`. بعد الرفض فضلت المنطقة تتطلب إذنًا. بعد القبول ظهر تأكيد عند الطرفين ودخل الضيف بالمشي والقفل كان مفعّل. [سجل الاختبار](verification.md#قبول-ورفض-دخول-غرفة-مقفولة)

[Spatial Audio & Video](https://support.gather.town/articles/4624155403-overview-of-spatial-audio-video) · [Private Areas](https://support.gather.town/articles/2550999600-overview-of-meeting-rooms-private-areas) · [Talk in a Bubble](https://support.gather.town/articles/3330510961-talk-in-a-bubble)

## Meeting View وMeeting Review

**Meeting View** وضع عرض للمحادثة الحالية. الـ Map View بيحتفظ بالماب والفيديوهات الصغيرة. Meeting View يقدّم شبكة فيها لحد 25 فيديو ظاهر في نفس الوقت ويتيح التنقل لباقي المشاركين. فتح فيديو أو شاشة مشتركة يطلع Full Screen مع باقي البطاقات مصغّرة. المتكلم النشط بيظهر بإطار أخضر وممكن يتقدّم في شريط الفيديوهات. [Changing Your Video View](https://support.gather.town/articles/3515338779-changing-your-video-view)

لو المقصود بـ **Meeting Review** هو الرجوع للاجتماع بعد ما يخلص، Gather V1 يوثّق **Meeting Recording** في الخطط المؤهلة، والـ recording bot بيشوف الاجتماع من Meeting View. مقارنة الإصدارات بتضع ملاحظات الاجتماعات والتفريغ بالذكاء الاصطناعي تحت Gather 2.0. [Record Meetings](https://support.gather.town/articles/6817140453-record-meetings) · [Gather 1.0 vs 2.0](https://support.gather.town/articles/2163640255-gather-1-0-vs-gather-2-0)

## فصل الحالات في مشروعنا

نعامل موقع الشخص، ودخول المنطقة، وعضوية جلسة الصوت، واختيار وضع العرض كحالات مستقلة. التحويل بين Map View وMeeting View يستخدم سياق المحادثة نفسه. قبل الدمج نختبر بوجود حسابين إن العرض ما بيعملش Join إضافي أو يفتح المايك تلقائيًا، وإن الخروج أو الرفض يقفل الاتصال المطلوب. اختبارات Gather الحية لهذه الحالات لسه مطلوبة.
