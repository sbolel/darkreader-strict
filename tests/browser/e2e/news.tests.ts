describe('News', () => {
    it('keeps news empty and leaves the banner out of the loaded popup', async () => {
        await popupUtils.exists('.header__app-toggle');
        expect((await backgroundUtils.collectData()).news).toEqual([]);
        await expect(popupUtils.hasElement('.news:not(:has(.news__mobile)), .news-button[href="#news"], .news-section')).resolves.toBe(false);
    });
});
