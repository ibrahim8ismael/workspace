# الشخصيات والـ hovers والتفاعلات

## الشخصية والحركة

Gather V1 بيمثّل اللوك كاختيارات قابلة للتركيب زي لون البشرة والشعر والملابس والإكسسوارات. لقينا 3 strips أصلية في المشروع، فيها شخصية الزي الرسمي من مثال الـ SDK وشخصية قديمة والـ silhouette الاحتياطي. شيتات عميل Classic الحالية **512 × 64**، والفريم **32 × 64**. الفايل القديم **512 × 32**، والفريم **32 × 32**. [ملفات الشخصيات ومصادرها](../gather-v1-originals/avatars/README.md) · [Customize Your Avatar](https://support.gather.town/articles/9272295499-customize-your-avatar)

| الاتجاه | فريم الوقوف | ترتيب تبديل فريمات المشي |
| --- | ---: | --- |
| جنوب | 0 | 1، 0، 2، 0 |
| غرب | 3 | 4، 3، 5، 3 |
| شمال | 6 | 7، 6، 8، 6 |
| شرق | 9 | 10، 9، 11، 9 |

الـ indexes بتبدأ من صفر. المشي **7 FPS** في نسخة العميل اللي اتراجعِت. الأربع قراءات في اللوب بتعيد استخدام فريم الوقوف. الرقص يستخدم الفريمات **12–15**، والإدخال الافتراضي `Z`. Ghost Mode يقلل عتامة الشخصية عند التفعيل بشغل الـ tween. القيمة المقروءة من نسخة العميل **0.5 خلال 250 ms**. ده توقيت مرصود في الكود، وممكن يختلف حسب نسخة العميل. [بيانات الفريمات](../gather-v1-originals/avatars/manifest.json) · [عميل Classic المنشور](https://app.gather.town/bundle.7316a67c19de76292a71.js) · [Keyboard Shortcuts](https://support.gather.town/articles/4590630457-keyboard-shortcuts)

محاذاة القدم مع البلاطة مهمة أثناء تبديل الفريمات. عينات الـ strips دي تكفي لتجربة الوقوف والمشي والرقص. حالة القعود الفعلية في Gather، والـ offset الخاص بكل نوع كرسي، وتفاعل القعدة مع بداية المشي، محتاجين تحقق منفصل. التصدير فيه أماكن الكراسي وأصولها، وده مش عقد للجلوس في المحرك.

## الـ hover حسب الهدف

| الهدف | المتوقع إظهاره أو تنفيذه |
| --- | --- |
| مكتب متاح | إبراز منطقة المكتب وخيار Claim حسب الصلاحية |
| المكتب بتاعك | Customize أو Unclaim. أدوات الديسك ترتبط بالمنطقة والملكية |
| مكتب أو avatar شخص تاني | Wave أو رسالة مباشرة. لون نقطة الحالة له معنى حضور |
| عنصر تفاعلي | صورة أو outline للـ highlight عند توفرها. القرب يحدد أهلية التفاعل مع `X` |
| غرفة أو منطقة عمل | اسم أو حدود المنطقة حسب هدف الـ hover. دخولها له قواعد مستقلة عن الـ hover |
| محادثة قائمة في Participants Panel | ظهور خيار Walk Over المناسب للمحادثة |

نسخة العميل بتسجل pointer over/out/down للـ avatars. للعناصر مسار منفصل لدخول المؤشر وتحريكه وخروجه. يعني اختيار هدف الـ hover غير اختيار أقرب عنصر للتفاعل. وفي مناطق خاصة، أحد مسارات ظهور outline بيستخدم tween بقيم **250/350/400 ms** حسب السياق. القيمة الدقيقة لكل حالة من الـ hovers لسه ما اتقاستش. [عميل Classic المنشور](https://app.gather.town/bundle.7316a67c19de76292a71.js) · [Claim and Customize Your Desk](https://support.gather.town/articles/3227467030-claim-and-customize-your-desk) · [Participants Panel](https://support.gather.town/articles/3602925011-participants-panel-overview)

**Activation distance** الافتراضية للعنصر التفاعلي هي 3 بلاطات حسب Gather. المسافة بتتقاس من أقرب حافة لمساحة العنصر وتشمل الاتجاهات القطرية. الـ highlight المرجعي موجود لبعض العناصر كصورة منفصلة. خصائص زي `distThreshold` و`previewMessage` و`type` و`extensionClass` بتساعد نختار سلوك التفاعل عند الاستيراد. [Activation Distance](https://support.gather.town/articles/5841805275-activation-distance) · [Objects Overview](https://support.gather.town/articles/5874848981-objects-overview)

## لما حد يتكلم

الـ **presence** والـ **active speaking** حالتين مختلفتين. النقطة الملوّنة جنب الاسم بتدل على حالة التواجد. الـ speaking بيروح كحالة مؤقتة في عميل Classic عبر `activelySpeaking`، والـ SDK بيستقبل `playerActivelySpeaks`.

- عميل Gather اللي اتراجعِت نسخته بيغيّر **إطار بطاقة الاسم** للمتكلم البعيد للأخضر، وبيحدّث ترتيب الفيديوهات مؤقتًا عشان اللي بيتكلم يبان في الشريط.
- فيديو المتكلم ممكن يظهر بإطار أخضر. ده سلوك موثّق، وده يفرق عن حركة الأفاتار نفسها. ما لقيناش فريمات كلام مستقلة للشخصيات البشرية في الـ strips اللي نزلناها. المشي بيستمر بفريماته وهو بيتكلم، وإشارة الكلام بتتطبق في طبقة العرض.
- العميل اللي راجعناه بيستثني اللاعب المحلي من إشارة talking في مسار رسم بطاقة الاسم. في الاختبار الحي، الضيف شاف الإطار الأخضر على بلاطة العضو وعلامة فوق شخصيته أثناء الكلام، واختفاء الإطار عند الهدوء والكتم. زمن الاستجابة وطريقة اكتشاف الصوت لسه محتاجين قياس. [سجل الاختبار](verification.md#مؤشر-الكلام)
- Wave وEmotes ليهم حالة منفصلة. Gather ممكن يعرض الـ emote فوق الشخصية، وفي بطاقة الفيديو، وفي موجز التفاعلات. تنبيه **Wave** من شخص لشخص يختلف عن عرض emote عام، وفيه حالات يقدر الطرف التاني فيها يضغط Walk Over.

[Changing Your Video View](https://support.gather.town/articles/3515338779-changing-your-video-view) · [Emotes](https://support.gather.town/articles/2109189467-use-emotes-and-customize-the-emote-bar) · [Start Conversations](https://support.gather.town/articles/4772337318-start-conversations-wave-ring-and-walk-over)

## قاعدة التنفيذ عندنا

نفصل `facing` و`moving` و`emote` و`speaking` و`presence` و`hoverTarget` في الواجهة عشان تغيير حالة ما يعيدش تشغيل أنيميشن حالة تانية. مشروعنا عنده إشارات Active Speakers من LiveKit، وبيحدّثها عند الكتم أو توقف نشر التراك أو خروج المشارك. نتأكد من نفس الحالات في نسخة Hello World قبل اعتماد إشارة الكلام. مرجع المشروع على `origin/master` هو `apps/web/src/features/office/proximity-audio-session.ts`.
